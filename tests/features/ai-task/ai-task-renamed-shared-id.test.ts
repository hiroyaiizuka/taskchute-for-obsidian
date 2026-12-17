import { flush } from './aiRunTurnsHarness'
import { Obsidian, TASKS } from './renamedNoteHarness'

const note = (name: string) => `${TASKS}/${name}.md`
const A = note('A')
const B = note('B')
const TODAY = '2026-12-16'
const TOMORROW = '2026-12-17'

/**
 * The id of a timer is made from the path its note had. A note renamed at work
 * keeps it, so a new note under the old name must get another one (LEV-572).
 */
describe('a new note takes the name a note at work had', () => {
  let obsidian: Obsidian

  afterEach(() => {
    obsidian.closeViews()
    jest.useRealTimers()
    jest.restoreAllMocks()
  })

  const create = (kind: 'human' | 'ai', taskId: string, more: Record<string, unknown> = {}) =>
    obsidian.vault.note(A, {
      tags: ['task'], target_date: TODAY, taskId, ...(kind === 'ai' ? { ai_task: true, ai_task_host: 'claude' } : {}), ...more,
    })
  const reload = () => obsidian.views[0].reloadTasksAndRestore()
  const idOf = (path: string) => obsidian.row(path).instanceId
  const timerOf = (path: string) => obsidian.timers().filter((timer) => timer.taskPath === path)
  const logged = (day?: string) =>
    obsidian.log(day).map(({ taskTitle, durationSec }) => `${taskTitle} ${durationSec / 60}m`).sort()
  const killed = () => obsidian.children.map((child) => child.killed)
  const openTomorrow = async () => {
    obsidian.closeViews()
    await obsidian.openView(new Date(2026, 11, 17))
  }

  const daily = {
    isRoutine: true, routine_type: 'daily', routine_interval: 1, routine_enabled: true, routine_start: TODAY,
  }
  describe.each([
    ['human', 'a task', {}],
    ['human', 'a routine', daily],
    ['ai', 'a task', {}],
    ['ai', 'a routine', daily],
  ] as const)('%s, %s: the renamed one goes on tomorrow', (kind, _name, more) => {
    const begin = async () => {
      obsidian = new Obsidian()
      create(kind, 'tc-a', more)
      await obsidian.openView()
      await obsidian.play(A)
      obsidian.wait(10)
      await obsidian.vault.rename(A, B)
      await obsidian.moveToDate(B, TOMORROW)
      create(kind, 'tc-new', more)
      await reload()
      expect(obsidian.states()).toEqual({ A: 'idle' })
    }

    test('▶ and ■ on the new one leave the timer and the AI of the renamed one alone', async () => {
      await begin()
      const [timer] = timerOf(B)

      await obsidian.play(A)
      expect(timerOf(B)).toEqual([timer])
      obsidian.wait(5)
      await obsidian.stop(A)

      expect(timerOf(B)).toEqual([timer])
      expect(logged()).toEqual(['A 5m'])
      if (kind === 'ai') {
        expect(killed()).toEqual([[], ['SIGTERM']])
        expect(obsidian.ais()).toContainEqual(['B', 'running'])
      }
      await openTomorrow()
      expect(obsidian.states()).toMatchObject({ B: 'running' })
      await obsidian.stop(B)
      expect(logged(TOMORROW).concat(logged())).toContain('B 15m')
    })

    test.each(['reset', 'delete'] as const)('so does %s on the new one', async (operation) => {
      await begin()
      const [timer] = timerOf(B)
      await obsidian.play(A)

      await obsidian[operation](A)

      expect(timerOf(B)).toEqual([timer])
      if (kind === 'ai') expect(killed()[0]).toEqual([])
    })

    test.each<[string, () => Promise<void>]>([
      ['is done there', () => obsidian.stop(B)],
      ['is deleted there', () => obsidian.delete(B)],
      ['is moved back to today', () => obsidian.moveToDate(B, TODAY)],
    ])('the timer of the new one holds when the renamed one %s', async (_what, operate) => {
      await begin()
      await obsidian.play(A)
      const [timer] = timerOf(A)
      await openTomorrow()
      await operate()
      expect(timerOf(A)).toEqual([timer])

      obsidian.closeViews()
      await obsidian.openView()
      for (let read = 0; read < 3; read++) {
        await reload()
        expect(obsidian.states()).toMatchObject({ A: 'running' })
        expect(idOf(A)).toBe(timer.instanceId)
      }
      obsidian.wait(5)
      await obsidian.stop(A)
      await reload()

      expect(obsidian.states()).toMatchObject({ A: 'done' })
      expect(timerOf(A)).toEqual([])
      expect(logged()).toContain('A 5m')
    })
  })

  test.each(['human', 'ai'] as const)('%s: reading the list again takes no id from a timer', async (kind) => {
    obsidian = new Obsidian()
    create(kind, 'tc-a')
    await obsidian.openView()
    const id = idOf(A)
    await reload()
    expect(idOf(A)).toBe(id)
    await obsidian.play(A)
    await reload()
    await reload()
    expect(idOf(A)).toBe(id)
    expect(obsidian.states()).toEqual({ A: 'running' })

    await obsidian.vault.rename(A, B)
    await reload()
    await reload()

    expect(idOf(B)).toBe(id)
    expect(obsidian.states()).toEqual({ B: 'running' })
    expect(timerOf(B).map((timer) => timer.instanceId)).toEqual([id])
    obsidian.wait(5)
    await obsidian.stop(B)
    expect(logged()).toEqual(['B 5m'])
    expect(obsidian.timers()).toEqual([])
  })

  describe.each(['human', 'ai'] as const)('started from a link or ⚡ while it is of another day; the renamed one is %s', (kind) => {
    const begin = async () => {
      obsidian = new Obsidian()
      create(kind, 'tc-a')
      await obsidian.openView()
      await obsidian.play(A)
      obsidian.wait(10)
      await obsidian.vault.rename(A, B)
    }
    const start = () => obsidian.views[0].startAiTaskForRequest('tc-new')
    const isLast = () => obsidian.children[obsidian.children.length - 1]

    test.each(['at once', 'the list read again'])('at work: each has its own timer and log (%s)', async (when) => {
      await begin()
      create('ai', 'tc-new', { target_date: TOMORROW })
      if (when !== 'at once') await reload()

      expect(await start()).toBe('started')
      await flush()

      expect(obsidian.states()).toEqual({ A: 'running', B: 'running' })
      expect(idOf(A)).not.toBe(idOf(B))
      expect(obsidian.vault.frontmatter(A).target_date).toBe(TODAY)
      obsidian.wait(5)
      await obsidian.stop(B)
      expect(obsidian.states()).toEqual({ A: 'running', B: 'done' })
      expect(isLast().killed).toEqual([])
      obsidian.wait(5)
      await obsidian.stop(A)
      await reload()
      expect(obsidian.states()).toEqual({ A: 'done', B: 'done' })
      expect(logged()).toEqual(['A 10m', 'B 15m'])
      expect(obsidian.timers()).toEqual([])
    })

    test('done: it starts, and both are logged', async () => {
      await begin()
      await obsidian.stop(B)
      create('ai', 'tc-new', { target_date: TOMORROW })
      await reload()

      expect(await start()).toBe('started')
      await flush()

      expect(obsidian.states()).toEqual({ A: 'running', B: 'done' })
      expect(obsidian.vault.frontmatter(A).target_date).toBe(TODAY)
      obsidian.wait(5)
      await obsidian.stop(A)
      await reload()
      expect(logged()).toEqual(['A 5m', 'B 10m'])
    })

    test('at work tomorrow: its timer stays', async () => {
      await begin()
      await obsidian.moveToDate(B, TOMORROW)
      create('ai', 'tc-new', { target_date: TOMORROW })
      await reload()
      const [timer] = timerOf(B)

      expect(await start()).toBe('started')
      await flush()
      obsidian.wait(5)
      await obsidian.stop(A)

      expect(timerOf(B)).toEqual([timer])
      expect(logged()).toEqual(['A 5m'])
    })
  })

  /** A sync may take a note away for a while. */
  test.each(['human', 'ai'] as const)('%s: the note at work is not there, and the new one is deleted: the timer stays', async (kind) => {
    obsidian = new Obsidian()
    create(kind, 'tc-a')
    await obsidian.openView()
    await obsidian.play(A)
    await obsidian.vault.rename(A, B)
    const [timer] = timerOf(B)
    const away = obsidian.vault.files.get(B)!
    obsidian.vault.files.delete(B)
    create(kind, 'tc-new')
    await reload()
    expect(obsidian.states()).toEqual({ A: 'idle' })

    await obsidian.delete(A)
    obsidian.vault.files.set(B, away)
    await reload()

    expect(obsidian.states()).toEqual({ B: 'running' })
    expect(timerOf(B)).toEqual([timer])
  })

  test.each([
    ['is broken', (text: string) => `${text.slice(0, 20)}`],
    ['is no list', () => '{}'],
  ])('a list of timers that %s stops no start', async (_what, spoil) => {
    obsidian = new Obsidian()
    create('human', 'tc-a')
    await obsidian.openView()
    await obsidian.play(A)
    await obsidian.vault.rename(A, B)
    create('ai', 'tc-new', { target_date: TOMORROW })
    const path = 'TaskChute/Log/running-task.json'
    obsidian.vault.put(path, spoil(obsidian.vault.files.get(path)?.text ?? ''))

    expect(await obsidian.views[0].startAiTaskForRequest('tc-new')).toBe('started')
    await flush()

    expect(obsidian.states()).toMatchObject({ A: 'running' })
    expect(obsidian.vault.frontmatter(A).target_date).toBe(TODAY)
    expect(idOf(A)).not.toBe(idOf(B))
  })
})
