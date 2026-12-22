import { TFile } from 'obsidian'
import { canMoveTo, moveTaskCard, needsTimes, type MoveTaskCardHost } from '@/features/project/board/moveTaskCard'
import type { TaskCard, TaskCardFacts, TaskColumn } from '@/features/project/board/taskBoardModel'
import type { TaskTimerChange, TaskTimerChangeOutcome } from '@/features/core/services/RequestedTaskChange'

const NOW = new Date(2026, 11, 22, 15, 0)
const TODAY = '2026-12-22'
const doneToday = { date: TODAY, start: '09:00:00', stop: '09:30:00', completed: true }
const doneBefore = { ...doneToday, date: '2026-12-20' }

const RUN = { instanceId: 'run-1', startTime: NOW, entry: {} }

function setUp(
  column: TaskColumn,
  over: Partial<TaskCardFacts> = {},
  frontmatter: Record<string, unknown> = {},
  outcome: TaskTimerChangeOutcome = 'changed',
  forgotten = false,
  restored: TaskTimerChangeOutcome = 'changed',
) {
  const file = Object.assign(new TFile(), { path: 'T.md', stat: { ctime: new Date(2026, 11, 1).getTime(), mtime: 0, size: 0 } })
  const changes: TaskTimerChange[] = []
  let writes = 0
  const host = {
    app: {
      vault: { getAbstractFileByPath: () => file },
      fileManager: {
        processFrontMatter: (_file: TFile, write: (fm: Record<string, unknown>) => void) => {
          writes += 1
          write(frontmatter)
          return Promise.resolve()
        },
      },
    },
    changeTimer: (_file: TFile, change: TaskTimerChange) => {
      changes.push(change)
      if (change.kind === 'reset' && outcome === 'changed' && !forgotten) change.onUndone?.([RUN])
      return Promise.resolve(change.kind === 'restore' ? restored : outcome)
    },
  } as unknown as MoveTaskCardHost
  const card: TaskCard = {
    isRoutine: false,
    isToday: false,
    targetDate: null,
    handStatus: null,
    reopenedAt: null,
    runningSince: null,
    runs: [],
    run: null,
    commentCount: 0,
    ...over,
    column,
    task: { path: 'T.md', name: 'T', goalPath: null, goalSource: null, isToday: false, subtasks: [] },
  }
  const move = (to: TaskColumn, times?: { start: string; stop: string }) => moveTaskCard(host, card, to, NOW, times)
  return { move, changes, frontmatter, writes: () => writes }
}

test('to "In progress" the timer starts, and nothing else is written', async () => {
  const it = setUp('today', { isToday: true })
  await it.move('running')
  expect(it.changes).toEqual([{ kind: 'start' }])
  expect(it.writes()).toBe(0)
})

test('to "Done" a running task stops, another gets the times given', async () => {
  const running = setUp('running')
  await running.move('done')
  expect(running.changes).toEqual([{ kind: 'stop' }])

  const idle = setUp('todo', { reopenedAt: '2026-12-22T05:00:00.000Z' }, { reopened_at: '2026-12-22T05:00:00.000Z' })
  await idle.move('done', { start: '09:00', stop: '09:30' })
  expect(idle.changes).toEqual([{ kind: 'complete', start: '09:00', stop: '09:30', again: true }])
})

test('back to "To do" undoes today\'s run and takes the task off today', async () => {
  const it = setUp('done', { isToday: true, runs: [doneToday] }, { target_date: TODAY })
  await it.move('todo')
  expect(it.changes).toEqual([{ kind: 'reset', onUndone: expect.any(Function) }])
  expect(it.frontmatter).toEqual({})
})

test('a task done on an earlier day keeps that run, whatever today had, and is marked as put back', async () => {
  const it = setUp('done', { runs: [doneBefore], handStatus: 'done' }, { target_date: '2026-12-20', status: 'done' }, 'unchanged')
  await it.move('todo')
  expect(it.changes).toEqual([{ kind: 'reset', onUndone: expect.any(Function) }])
  expect(it.frontmatter).toEqual({ reopened_at: NOW.toISOString() })
})

test('a task running again after an earlier run is not done again when it is put back', async () => {
  const it = setUp('running', { isToday: true, runs: [doneBefore] }, { target_date: TODAY })
  await it.move('todo')
  expect(it.changes).toEqual([{ kind: 'reset', onUndone: expect.any(Function) }])
  expect(it.frontmatter).toEqual({ reopened_at: NOW.toISOString() })
})

test('to "Today" the task gets today\'s date, unless it is on the list already', async () => {
  const later = setUp('todo', { targetDate: '2026-12-25' }, { target_date: '2026-12-25' })
  await later.move('today')
  expect(later.changes).toEqual([])
  expect(later.frontmatter).toEqual({ target_date: TODAY })

  const running = setUp('running', { isToday: true, isRoutine: true })
  await running.move('today')
  expect(running.changes).toEqual([{ kind: 'reset', onUndone: expect.any(Function) }])
  expect(running.writes()).toBe(0)
})

test('a routine does not go back to "To do"', async () => {
  expect(canMoveTo({ isRoutine: true }, 'todo')).toBe(false)
  const it = setUp('today', { isRoutine: true, isToday: true })
  await it.move('todo')
  expect(it.changes).toEqual([])
  expect(it.writes()).toBe(0)
})

test('a timer that did not change leaves the note as it was', async () => {
  const it = setUp('done', { runs: [doneToday] }, { target_date: TODAY }, 'failed')
  await expect(it.move('todo')).rejects.toThrow('reset')
  expect(it.frontmatter).toEqual({ target_date: TODAY })
})

test('times are asked only of a task that was not running', () => {
  expect(needsTimes({ column: 'today' }, 'done')).toBe(true)
  expect(needsTimes({ column: 'running' }, 'done')).toBe(false)
  expect(needsTimes({ column: 'today' }, 'running')).toBe(false)
})

test('taken back, the run returns and the note has what it had', async () => {
  const it = setUp('done', { isToday: true, runs: [doneToday], handStatus: 'done' }, { target_date: TODAY, status: 'done' })
  const undo = await it.move('todo')
  expect(it.frontmatter).toEqual({})
  await undo?.()
  expect(it.frontmatter).toEqual({ target_date: TODAY, status: 'done' })
  expect(it.changes.at(-1)).toEqual({ kind: 'restore', runs: [RUN] })
})

test('taken back, an earlier day\'s run counts again, and what was changed since stays', async () => {
  const it = setUp('done', { runs: [doneBefore] }, { target_date: '2026-12-20' }, 'unchanged')
  const undo = await it.move('todo')
  it.frontmatter.target_date = '2026-12-30'
  await undo?.()
  expect(it.frontmatter).toEqual({ target_date: '2026-12-30' })
  expect(it.changes).toHaveLength(1)
})

test('a run that cannot come back leaves nothing to take back', async () => {
  const it = setUp('running', { isToday: true }, {}, 'changed', true)
  expect(await it.move('today')).toBeNull()
})

test('a run that is refused leaves the note as the move made it', async () => {
  const frontmatter = { target_date: TODAY, status: 'done' }
  const it = setUp('done', { runs: [doneToday, doneBefore], handStatus: 'done' }, frontmatter, 'changed', false, 'failed')
  const undo = await it.move('todo')
  const moved = { reopened_at: NOW.toISOString() }
  expect(it.frontmatter).toEqual(moved)
  await expect(undo?.()).rejects.toThrow('restore')
  expect(it.frontmatter).toEqual(moved)
})
