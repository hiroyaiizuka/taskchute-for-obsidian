import { TFile } from 'obsidian'
import { RequestedTaskChange, type RequestedTaskChangeHost, type UndoneRun } from '@/features/core/services/RequestedTaskChange'
import type { TaskInstance } from '@/types'

const PATH = 'Tasks/LP を書く.md'
const file = Object.assign(new TFile(), { path: PATH, basename: 'LP を書く', extension: 'md' })

const STARTED = new Date(2026, 11, 22, 9)

function row(state: TaskInstance['state'], extra: Partial<TaskInstance> = {}, isRoutine = false): TaskInstance {
  return {
    task: { file, path: PATH, name: 'LP を書く', frontmatter: {}, isRoutine },
    instanceId: `${state}-${Math.random()}`,
    state,
    slotKey: 'none',
    ...extra,
  }
}

function setup(options: { rows?: TaskInstance[]; candidate?: TaskInstance | null; offList?: TaskInstance[]; commented?: boolean; forgotten?: boolean; unsaved?: boolean; refused?: boolean; session?: 'opens' | 'gone' } = {}) {
  const rows = [...(options.rows ?? [])]
  let offList = [...(options.offList ?? [])]
  const calls: string[] = []
  const host: RequestedTaskChangeHost = {
    getRows: () => rows,
    loadCandidate: async () => options.candidate ?? null,
    dropCandidate: () => { calls.push('drop') },
    moveCandidateToToday: async (candidate) => { calls.push('move'); rows.push(candidate) },
    addExtraRow: async (candidate) => {
      calls.push('extra')
      const extra = row('idle', {}, candidate.task.isRoutine)
      rows.push(extra)
      return extra
    },
    canStart: async () => !options.refused,
    start: async (target) => { calls.push('start'); target.state = 'running' },
    hasComment: async () => options.commented === true,
    resume: async (target) => { calls.push(`resume ${target.instanceId}`); target.state = 'running' },
    complete: async (target, start, stop) => { calls.push(`complete ${start}-${stop}`); target.state = 'done' },
    reset: async (target) => { calls.push(`reset ${target.instanceId}`); target.state = 'idle'; return !options.unsaved },
    remember: async (target) => (options.forgotten ? null : { instanceId: target.instanceId, startTime: STARTED, entry: target.state === 'done' ? {} : null }),
    restoreFinished: async (run) => { calls.push(`write ${run.instanceId}`); return !options.unsaved },
    restoreTimer: async (target, run) => { calls.push(`time ${run.instanceId}`); target.state = 'running' },
    stopTimers: async () => {
      calls.push('stop')
      for (const target of rows) if (target.state === 'running') target.state = 'done'
      offList = []
    },
    loadTimersOffList: async () => offList,
    resetTimerOffList: async (timer) => { calls.push(`reset off list ${timer.instanceId}`); return !options.unsaved },
    isSession: () => options.session !== undefined,
    reopenSession: async () => { calls.push('reopen'); return options.session === 'opens' },
  }
  return { change: new RequestedTaskChange(host), calls, rows }
}

describe('start', () => {
  test('starts the row waiting on today\'s list', async () => {
    const { change, calls } = setup({ rows: [row('done', { stopTime: new Date() }), row('idle')] })
    await expect(change.apply(file, { kind: 'start' })).resolves.toBe('changed')
    expect(calls).toEqual(['start'])
  })

  test('puts a one-off task of another day on today\'s list first', async () => {
    const { change, calls } = setup({ candidate: row('idle') })
    await expect(change.apply(file, { kind: 'start' })).resolves.toBe('changed')
    expect(calls).toEqual(['move', 'drop', 'start'])
  })

  test('one whose AI cannot run keeps its day', async () => {
    const { change, calls } = setup({ candidate: row('idle'), refused: true })
    await expect(change.apply(file, { kind: 'start' })).resolves.toBe('failed')
    expect(calls).toEqual(['drop'])
  })

  test('a routine not due today runs as an extra row, its rule untouched', async () => {
    const { change, calls } = setup({ candidate: row('idle', {}, true) })
    await expect(change.apply(file, { kind: 'start' })).resolves.toBe('changed')
    expect(calls).toEqual(['extra', 'drop', 'start'])
  })

  test('a task finished today goes on from its last run', async () => {
    const early = row('done', { instanceId: 'early', stopTime: new Date(2026, 11, 22, 9) })
    const late = row('done', { instanceId: 'late', stopTime: new Date(2026, 11, 22, 15) })
    const { change, calls } = setup({ rows: [early, late] })
    await expect(change.apply(file, { kind: 'start' })).resolves.toBe('changed')
    expect(calls).toEqual(['resume late'])
  })

  test('a finished run that was written about stays, and another starts', async () => {
    const { change, calls } = setup({ rows: [row('done')], commented: true })
    await expect(change.apply(file, { kind: 'start' })).resolves.toBe('changed')
    expect(calls).toEqual(['extra', 'start'])
  })

  test('does not start a second timer for a task running on any day\'s list', async () => {
    const { change, calls } = setup({ rows: [row('idle')], offList: [row('running')] })
    await expect(change.apply(file, { kind: 'start' })).resolves.toBe('unchanged')
    expect(calls).toEqual([])
  })

  test('says so when the task cannot be listed today, or its start was refused', async () => {
    await expect(setup().change.apply(file, { kind: 'start' })).resolves.toBe('not-found')
    const refused = setup({ rows: [row('idle')] })
    const target = refused.rows[0]
    Object.defineProperty(target, 'state', { get: () => 'idle', set: () => undefined })
    await expect(refused.change.apply(file, { kind: 'start' })).resolves.toBe('failed')
  })

  test('a session\'s task reopens its conversation, also when finished today, and never runs as a task', async () => {
    const { change, calls } = setup({ rows: [row('done')], session: 'opens' })
    await expect(change.apply(file, { kind: 'start' })).resolves.toBe('changed')
    expect(calls).toEqual(['reopen'])
    await expect(setup({ session: 'gone' }).change.apply(file, { kind: 'start' })).resolves.toBe('failed')
  })
})

test('stop ends every timer of the task, and does nothing when none runs', async () => {
  const running = setup({ offList: [row('running')] })
  await expect(running.change.apply(file, { kind: 'stop' })).resolves.toBe('changed')
  expect(running.calls).toEqual(['stop'])
  await expect(setup({ rows: [row('idle')] }).change.apply(file, { kind: 'stop' })).resolves.toBe('unchanged')
})

test('reset undoes the timers of every day, and leaves an earlier finished run alone', async () => {
  const { change, calls } = setup({
    rows: [row('done', { instanceId: 'finished', stopTime: new Date() }), row('running', { instanceId: 'here' })],
    offList: [row('running', { instanceId: 'yesterday' })],
  })
  await expect(change.apply(file, { kind: 'reset' })).resolves.toBe('changed')
  expect(calls).toEqual(['reset off list yesterday', 'reset here'])
})

test('a reset that could not be saved is a failure', async () => {
  for (const rows of [{ rows: [row('done')] }, { offList: [row('running')] }]) {
    await expect(setup({ ...rows, unsaved: true }).change.apply(file, { kind: 'reset' })).resolves.toBe('failed')
  }
})

test('reset undoes today\'s last finished run when nothing runs', async () => {
  const { change, calls } = setup({ rows: [row('done', { instanceId: 'finished' })] })
  await expect(change.apply(file, { kind: 'reset' })).resolves.toBe('changed')
  expect(calls).toEqual(['reset finished'])
  await expect(change.apply(file, { kind: 'reset' })).resolves.toBe('unchanged')
})

describe('complete', () => {
  beforeEach(() => jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask'] }).setSystemTime(new Date(2026, 11, 22, 14, 0)))
  afterEach(() => jest.useRealTimers())

  test('records the times given, but never over a running timer', async () => {
    const listed = setup({ candidate: row('idle') })
    await expect(listed.change.apply(file, { kind: 'complete', start: '09:00', stop: '09:30' })).resolves.toBe('changed')
    expect(listed.calls).toEqual(['move', 'drop', 'complete 09:00-09:30'])
    const running = setup({ rows: [row('running')] })
    await expect(running.change.apply(file, { kind: 'complete', start: '09:00', stop: '09:30' })).resolves.toBe('failed')
    expect(running.calls).toEqual([])
  })

  test('does not record a second run of a task finished today', async () => {
    const { change, calls } = setup({ rows: [row('done')], candidate: row('idle') })
    await expect(change.apply(file, { kind: 'complete', start: '09:00', stop: '09:30' })).resolves.toBe('unchanged')
    expect(calls).toEqual([])
  })

  test('records another run of a task put back after it', async () => {
    const { change, calls } = setup({ rows: [row('done')] })
    await expect(change.apply(file, { kind: 'complete', start: '09:00', stop: '09:30', again: true })).resolves.toBe('changed')
    expect(calls).toEqual(['extra', 'complete 09:00-09:30'])
  })

  test.each([['09:00', '09:00'], ['10:00', '09:00'], ['13:50', '14:10'], ['', '09:00']])(
    'refuses %s to %s before touching the task',
    async (start, stop) => {
      const { change, calls } = setup({ rows: [row('idle')] })
      await expect(change.apply(file, { kind: 'complete', start, stop })).resolves.toBe('failed')
      expect(calls).toEqual([])
    },
  )
})

describe('what a stop finished', () => {
  test('is the row that was running, not one done before', async () => {
    const before = row('done', { instanceId: 'before', stopTime: new Date(2026, 11, 22, 9) })
    const running = row('running', { instanceId: 'running', stopTime: new Date(2026, 11, 22, 15) })
    const onDone = jest.fn()
    await setup({ rows: [before, running] }).change.apply(file, { kind: 'stop', onDone })
    expect(onDone.mock.calls).toEqual([[running]])
  })

  test('is nothing when the timer was on another day\'s list', async () => {
    const onDone = jest.fn()
    const { change } = setup({ rows: [row('done')], offList: [row('running')] })
    await expect(change.apply(file, { kind: 'stop', onDone })).resolves.toBe('changed')
    expect(onDone).not.toHaveBeenCalled()
  })
})

describe('taking a reset back', () => {
  const reset = async (options: Parameters<typeof setup>[0]) => {
    const it = setup(options)
    const onUndone = jest.fn<void, [UndoneRun[]]>()
    await it.change.apply(file, { kind: 'reset', onUndone })
    it.calls.length = 0
    return { ...it, runs: onUndone.mock.calls.at(0)?.[0] }
  }

  test('writes a finished run again, and lets a timer go on', async () => {
    const done = await reset({ rows: [row('done', { instanceId: 'finished' })] })
    await expect(done.change.apply(file, { kind: 'restore', runs: done.runs! })).resolves.toBe('changed')
    expect(done.calls).toEqual(['write finished'])
    const ran = await reset({ rows: [row('running', { instanceId: 'ran' })] })
    await expect(ran.change.apply(file, { kind: 'restore', runs: ran.runs! })).resolves.toBe('changed')
    expect(ran.calls).toEqual(['time ran'])
  })

  test('lists the task again when it was taken off today', async () => {
    const it = await reset({ rows: [row('running', { instanceId: 'ran' })], candidate: row('idle') })
    it.rows.length = 0
    await expect(it.change.apply(file, { kind: 'restore', runs: it.runs! })).resolves.toBe('changed')
    expect(it.calls).toEqual(['move', 'drop', 'time ran'])
  })

  test('leaves alone a run started since', async () => {
    const it = await reset({ rows: [row('done', { instanceId: 'finished' })] })
    it.rows[0].state = 'running'
    await expect(it.change.apply(file, { kind: 'restore', runs: it.runs! })).resolves.toBe('failed')
    expect(it.calls).toEqual([])
  })

  test('is not offered for a run that cannot come back', async () => {
    expect((await reset({ rows: [row('done')], forgotten: true })).runs).toBeUndefined()
    expect((await reset({ rows: [row('running')], offList: [row('running')] })).runs).toBeUndefined()
    expect((await reset({ rows: [row('done')], unsaved: true })).runs).toBeUndefined()
  })
})
