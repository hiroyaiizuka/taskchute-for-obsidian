import { groupOf } from '@/features/coordinator/projectThreads'
import { threadCompletion, type ThreadExecution } from '@/features/coordinator/threadCompletion'
import type { TaskLogEntry } from '@/types/ExecutionLog'
import { parseTaskLogSnapshot } from '@/utils/executionLogUtils'

const date = '2026-12-15'
const taskPath = 'Tasks/Lesson.md'
const taskId = 'lesson'
const instanceId = 'lesson-2026-12-15'
const startTime = new Date(2026, 11, 15, 9, 0, 0, 200)
const stopTime = new Date(2026, 11, 15, 9, 5, 0, 100)
const chat = {
  id: 'ai-run-1797292802500-1-1234abcd', host: 'claude' as const, task: taskPath,
  startedAt: startTime.getTime() + 2300, updatedAt: stopTime.getTime(), name: 'Lesson', outputs: [],
}
const execution: ThreadExecution = {
  run: { id: chat.id, host: chat.host, mode: 'chat', taskPath, taskId, instanceId, startedAt: chat.startedAt },
  target: { runId: chat.id, taskId, timer: { instanceId, startedAt: startTime.getTime() } },
  stopped: { task: { path: taskPath, taskId }, instanceId, date, state: 'done', startTime, stopTime },
}
const { run, target, stopped } = execution
const entry: TaskLogEntry = {
  taskPath, taskId, instanceId, taskTitle: 'Lesson', startTime: '09:00:00', stopTime: '09:05:00', durationSec: 299,
}

function month(rows: unknown = [entry], day = date) {
  return parseTaskLogSnapshot(JSON.stringify({ taskExecutions: { [day]: rows }, dailySummary: {} }))
}

describe('threadCompletion', () => {
  it('closes only the timed row even with a copy and another day of the routine', () => {
    const log = month([{ ...entry, instanceId: 'copy' }, entry])
    log.taskExecutions['2026-12-16'] = [{ ...entry, stopTime: '10:00:00' }]
    const completion = threadCompletion(chat, execution, log)
    expect(completion).toEqual({ chatId: chat.id, taskPath, endedAt: stopTime.getTime() })
    expect(groupOf({ chat, completion, questions: 0 })).toBe('closed')
  })

  it('does not infer a link from the task, the AI reply or the log alone', () => {
    expect(threadCompletion(chat, undefined, month())).toBeUndefined()
    expect(threadCompletion({ ...chat, id: 'another' }, execution, month())).toBeUndefined()
    expect(threadCompletion({ ...chat, task: undefined }, execution, month())).toBeUndefined()
    expect(threadCompletion({ ...chat, startedAt: chat.startedAt + 1 }, execution, month())).toBeUndefined()
  })

  it.each<Partial<ThreadExecution>>([
    { run: { ...run, taskId: undefined } },
    { run: { ...run, instanceId: undefined } },
    { run: { ...run, taskPath: 'Other/Lesson.md' } },
    { run: { ...run, mode: 'terminal' } },
    { run: { ...run, host: 'codex' } },
    { target: { ...target, runId: 'another' } },
    { target: { ...target, taskId: 'replacement' } },
    { target: { ...target, timer: undefined } },
    { target: { ...target, timer: { instanceId: 'copy', startedAt: startTime.getTime() } } },
    { stopped: { ...stopped, state: 'running' } },
    { stopped: { ...stopped, instanceId: 'copy' } },
    { stopped: { ...stopped, task: { path: taskPath, taskId: 'replacement' } } },
    { stopped: { ...stopped, startTime: undefined } },
    { stopped: { ...stopped, stopTime: new Date(NaN) } },
    { stopped: { ...stopped, date: '2026-12-16' } },
  ])('omits a broken run or timer link %j', change => {
    expect(threadCompletion(chat, { ...execution, ...change }, month())).toBeUndefined()
  })

  it('rejects a replay of the same row within the same logged second', () => {
    const replay = { ...stopped, startTime: new Date(startTime.getTime() + 400) }
    expect(threadCompletion(chat, { ...execution, stopped: replay }, month())).toBeUndefined()
  })

  it.each([startTime.getTime() - 1, stopTime.getTime() - 50, stopTime.getTime(), stopTime.getTime() + 1000, NaN])(
    'requires the timer to cover the chat start and a strictly later stop second (%s)',
    startedAt => {
      const observed = { ...execution, run: { ...run, startedAt } }
      expect(threadCompletion({ ...chat, startedAt }, observed, month())).toBeUndefined()
    },
  )

  describe('a timer stopped after midnight', () => {
    const start = new Date(2026, 11, 15, 23, 50, 0, 200)
    const end = new Date(2026, 11, 16, 0, 10, 0, 200)
    const overnightChat = { ...chat, startedAt: start.getTime() + 2300, updatedAt: end.getTime() }
    const overnight = {
      run: { ...run, startedAt: overnightChat.startedAt },
      target: { ...target, timer: { instanceId, startedAt: start.getTime() } },
      stopped: { ...stopped, startTime: start, stopTime: end },
    }
    const row = { ...entry, startTime: '23:50:00', stopTime: '00:10:00', durationSec: 1200 }

    it('closes the chat using the start day and the actual stop date', () => {
      const completion = threadCompletion(overnightChat, overnight, month([row]))
      expect(completion).toEqual({ chatId: chat.id, taskPath, endedAt: end.getTime() })
      expect(groupOf({ chat: overnightChat, completion, questions: 0 })).toBe('closed')
    })

    it('rejects a run from the next day and a mismatched duration', () => {
      expect(threadCompletion(overnightChat, overnight, month([row], '2026-12-16'))).toBeUndefined()
      expect(threadCompletion(overnightChat, overnight, month([{ ...row, durationSec: 1199 }]))).toBeUndefined()
    })
  })

  it('uses elapsed seconds to distinguish identical clock times a day apart', () => {
    const nextDay = new Date(2026, 11, 16, 9, 5, 0, 100)
    const observed = { ...execution, stopped: { ...stopped, stopTime: nextDay } }
    const log = month([{ ...entry, durationSec: 86_699 }])
    expect(threadCompletion(chat, observed, log)).toEqual({ chatId: chat.id, taskPath, endedAt: nextDay.getTime() })
    expect(threadCompletion(chat, observed, month())).toBeUndefined()
  })

  it.each<Partial<TaskLogEntry>>([
    { taskId: 'replacement' }, { taskId: undefined }, { taskPath: 'Other/Lesson.md' }, { instanceId: 'copy' },
    { startTime: '09:00:01' }, { stopTime: '09:04:59' }, { stopTime: '25:05:00' }, { stopTime: undefined },
    { durationSec: 300 }, { durationSec: undefined }, { isCompleted: false },
  ])('rejects a different or incomplete monthly entry %j', change => {
    expect(threadCompletion(chat, execution, month([{ ...entry, ...change }]))).toBeUndefined()
  })

  it('omits another date, ambiguous rows and malformed snapshots', () => {
    for (const log of [
      month([entry], '2026-12-16'), month([entry, { ...entry, taskId: 'replacement' }]),
      month([null]), month({}), month([{ ...entry, isCompleted: 'false' }]), parseTaskLogSnapshot(null),
    ]) {
      expect(threadCompletion(chat, execution, log)).toBeUndefined()
    }
  })
})
