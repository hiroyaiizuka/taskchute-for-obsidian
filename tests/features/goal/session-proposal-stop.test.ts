import { TFile } from 'obsidian'
import { GoalRepository } from '@/features/goal/GoalRepository'
import { watchSessionProposals } from '@/features/goal/goalSession'
import { path, record, tick, check, submit, fixture } from './proposalFixture'

beforeEach(() => { jest.useFakeTimers() })
afterEach(() => { document.body.replaceChildren(); jest.restoreAllMocks(); jest.useRealTimers() })

for (const mode of ['live', 'selective']) {
  test.each(['first', 'failure', 'child'])(mode + ' stops midway during creation (%s)', async stopAt => {
    const s = fixture(false, false)
    const children = stopAt === 'child'
    const names = children ? [] : stopAt === 'failure' ? ['First', 'Failed', 'Next'] : ['First', 'Next']
    const goals = children ? ['First', 'Next'] : ['Child']
    const data = JSON.stringify({
      version: 1, target: { kind: 'goal', name: 'Site' },
      tasks: names.map(name => ({ name })), goals: goals.map(name => ({ name, successLine: 'Done' })),
    })
    s.files.set(path, data)
    const gate: { release?: () => void } = {}
    const created: string[] = []
    const create = async (name: string) => {
      if (name === (stopAt === 'failure' ? 'Failed' : 'First')) {
        await new Promise<void>(resolve => { gate.release = resolve })
        if (name === 'Failed') throw new Error('offline')
      }
      created.push(name)
      const file = Object.assign(new TFile(), { path: name + '.md', basename: name })
      s.files.set(file.path, '# ' + name)
      return file
    }
    s.create.mockImplementation(create)
    jest.spyOn(GoalRepository.prototype, 'create').mockImplementation(({ name }) => create(name))
    let stop!: () => void
    if (mode === 'live') {
      const manager = { getRun: () => ({ status: 'running' }) }
      const plugin = { ...s.host, aiTaskManager: manager, register: (fn: () => void) => { stop = fn } }
      watchSessionProposals(plugin as never, manager, 'run', path, s.target, 'goal', 'tree')
      await jest.advanceTimersByTimeAsync(1600)
    } else {
      stop = s.start()
      await s.review()
      names.forEach((_, i) => check('task-' + i).click())
      goals.forEach((_, i) => check('goal-' + i).click())
      await submit()
    }
    expect(gate.release).toBeDefined()
    stop()
    gate.release!()
    await tick()
    expect(created).toEqual(['First'])
    expect(s.files.get(path)).toBe(data)
    expect(s.files.get(record)).toBe(JSON.stringify([children ? 'goal:first' : 'task:first']))
    s.files.set('First.md', 'Manual edit')

    // A fresh app must be able to recover from just the files on disk.
    const restarted = fixture(false, false)
    restarted.files.clear()
    for (const [file, text] of s.files) restarted.files.set(file, text)
    restarted.create.mockImplementation(async name => {
      created.push(name)
      return Object.assign(new TFile(), { path: name + '.md', basename: name })
    })
    jest.spyOn(GoalRepository.prototype, 'create').mockImplementation(async ({ name }) => {
      created.push(name)
      restarted.files.set(name + '.md', '# ' + name)
      return Object.assign(new TFile(), { path: name + '.md', basename: name })
    })
    restarted.start()
    await restarted.review()
    expect(check(children ? 'goal-0' : 'task-0').disabled).toBe(true)
    const select = (field: string) => {
      expect(check(field).disabled).toBe(false)
      check(field).click()
    }
    names.forEach((_, i) => { if (i) select('task-' + i) })
    goals.forEach((_, i) => { if (!children || i) select('goal-' + i) })
    await submit()
    expect(created).toEqual([...names, ...goals])
    expect(restarted.files.get('First.md')).toBe('Manual edit')
    expect(restarted.files.has(path)).toBe(false)
  })
}
