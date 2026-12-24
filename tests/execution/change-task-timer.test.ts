import { TFile } from 'obsidian'
import { changeTaskTimer, type TaskTimerView } from '@/features/core/services/changeTaskTimer'
import type { TaskTimerChangeOutcome } from '@/features/core/services/RequestedTaskChange'
import { getToday } from '@/utils/date'

const file = Object.assign(new TFile(), { path: 'Tasks/a.md' })

function view(name: string, date: string, log: string[], outcome: TaskTimerChangeOutcome = 'changed'): TaskTimerView {
  return {
    getCurrentDateString: () => date,
    reloadTasksAndRestore: async () => { log.push(`${name} reads`) },
    changeTaskTimerForRequest: async (_file, change) => {
      log.push(`${name} ${change.kind}`)
      await Promise.resolve()
      log.push(`${name} ${change.kind} done`)
      return outcome
    },
  }
}

function views(open: TaskTimerView[], background: TaskTimerView | null, log: string[]) {
  return {
    getViews: () => open,
    createBackgroundView: async () =>
      background && { view: background, close: () => { log.push('closed') } },
  }
}

test('works in the open view on today, and the other views read the change in', async () => {
  const log: string[] = []
  const open = [view('yesterday', '2020-01-01', log), view('today', getToday(), log)]
  await expect(changeTaskTimer(views(open, null, log), file, { kind: 'start' })).resolves.toBe('changed')
  expect(log).toEqual(['today reads', 'today start', 'today start done', 'yesterday reads'])
})

test('with no view on today it works in one of its own, and leaves the dates on screen alone', async () => {
  const log: string[] = []
  const open = [view('yesterday', '2020-01-01', log)]
  const source = views(open, view('background', getToday(), log), log)
  await expect(changeTaskTimer(source, file, { kind: 'stop' })).resolves.toBe('changed')
  expect(log).toEqual(['background reads', 'background stop', 'background stop done', 'closed', 'yesterday reads'])
})

test('a view opened while the background one works reads the change in', async () => {
  const log: string[] = []
  const source = views([], view('background', getToday(), log), log)
  const { createBackgroundView } = source
  source.createBackgroundView = async () => {
    source.getViews = () => [view('new', getToday(), log)]
    return createBackgroundView()
  }
  await expect(changeTaskTimer(source, file, { kind: 'stop' })).resolves.toBe('changed')
  expect(log.slice(-2)).toEqual(['closed', 'new reads'])
})

test('nothing is read again when nothing changed, and no view at all is a failure', async () => {
  const log: string[] = []
  const open = [view('yesterday', '2020-01-01', log), view('today', getToday(), log, 'unchanged')]
  await expect(changeTaskTimer(views(open, null, log), file, { kind: 'stop' })).resolves.toBe('unchanged')
  expect(log).not.toContain('yesterday reads')
  await expect(changeTaskTimer(views([], null, log), file, { kind: 'stop' })).resolves.toBe('failed')
})

test('changes asked for in a row run one after another, also after one that threw', async () => {
  const log: string[] = []
  const today = view('today', getToday(), log)
  const source = views([today], null, log)
  const broken = { ...today, changeTaskTimerForRequest: () => Promise.reject(new Error('disk')) }
  source.getViews = () => [broken]
  const first = changeTaskTimer(source, file, { kind: 'start' })
  await expect(first).rejects.toThrow('disk')
  source.getViews = () => [today]
  await Promise.all([
    changeTaskTimer(source, file, { kind: 'start' }),
    changeTaskTimer(source, file, { kind: 'stop' }),
  ])
  expect(log.filter((entry) => !entry.includes('reads'))).toEqual([
    'today start', 'today start done', 'today stop', 'today stop done',
  ])
})

test('a view moved to another day while it was reading is not worked in', async () => {
  const log: string[] = []
  let date = getToday()
  const moved: TaskTimerView = {
    ...view('moved', date, log),
    getCurrentDateString: () => date,
    reloadTasksAndRestore: async () => { log.push('moved reads'); date = '2099-01-01' },
  }
  const source = views([moved], view('background', getToday(), log), log)
  await expect(changeTaskTimer(source, file, { kind: 'start' })).resolves.toBe('changed')
  expect(log).toEqual(['moved reads', 'background reads', 'background start', 'background start done', 'closed', 'moved reads'])
})

test('a change that was made stays made when another view cannot read it in', async () => {
  const error = jest.spyOn(console, 'error').mockImplementation(() => undefined)
  const log: string[] = []
  const broken = { ...view('broken', '2020-01-01', log), reloadTasksAndRestore: () => Promise.reject(new Error('closed')) }
  const open = [broken, view('yesterday', '2020-01-02', log), view('today', getToday(), log)]
  await expect(changeTaskTimer(views(open, null, log), file, { kind: 'start' })).resolves.toBe('changed')
  expect(log).toContain('yesterday reads')
  error.mockRestore()
})
