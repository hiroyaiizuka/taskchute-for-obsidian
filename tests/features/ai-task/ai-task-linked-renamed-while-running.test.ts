import { flush } from './aiRunTurnsHarness'
import { Obsidian, TASKS } from './renamedNoteHarness'

const HUMAN = `${TASKS}/Write.md`
const AI = `${TASKS}/Review.md`

type HumanIs = 'humanTask' | 'humanRoutine'
type Renamed = 'nothing' | 'the AI' | 'the human task' | 'both' | 'the human task twice' | 'the human task and back'

describe('one note of a linked pair is renamed while its AI runs (LEV-572)', () => {
  let obsidian: Obsidian
  let human: string
  let ai: string

  const rename = async (from: string, name: string) => {
    const to = `${TASKS}/${name}.md`
    await obsidian.vault.rename(from, to)
    return to
  }
  const renames: Record<Renamed, () => Promise<void>> = {
    nothing: async () => undefined,
    'the AI': async () => void (ai = await rename(ai, 'New review')),
    'the human task': async () => void (human = await rename(human, 'New write')),
    both: async () => {
      human = await rename(human, 'New write')
      ai = await rename(ai, 'New review')
    },
    'the human task twice': async () => {
      human = await rename(human, 'New write')
      human = await rename(human, 'Newer write')
    },
    'the human task and back': async () => {
      human = await rename(human, 'New write')
      human = await rename(human, 'Write')
    },
  }
  const states = () => {
    const rows = obsidian.rows()
    const of = (path: string) => rows.filter((row) => row.path === path).map((row) => row.state).join() || 'gone'
    return { human: of(human), ai: of(ai) }
  }
  const aiExits = async () => {
    obsidian.children[0].say({})
    obsidian.children[0].exit(0)
    await flush()
  }
  const begin = async (startedFrom: 'human' | 'ai', mode?: 'headless' | 'terminal', humanIs: HumanIs = 'humanTask') => {
    obsidian = new Obsidian(mode)
    human = obsidian[humanIs]('Write', 'tc-write')
    ai = obsidian.linkedRoutine('Review', 'tc-review', 'Write')
    await obsidian.openView()
    await obsidian.play(startedFrom === 'human' ? human : ai)
    obsidian.wait(10)
    expect(states()).toEqual({ human: 'running', ai: 'running' })
    expect(obsidian.children).toHaveLength(1)
  }

  afterEach(() => {
    obsidian.closeViews()
    jest.useRealTimers()
    jest.restoreAllMocks()
  })

  const ends: Array<[string, () => Promise<void>, { human: string; ai: string }, string[]]> = [
    ['the AI ends on its own', () => aiExits(), { human: 'done', ai: 'done' }, []],
    ['■ on the human task', () => obsidian.stop(human), { human: 'done', ai: 'done' }, ['SIGTERM']],
    ['■ on the AI', () => obsidian.stop(ai), { human: 'done', ai: 'done' }, ['SIGTERM']],
    ['the human task goes back to idle', () => obsidian.reset(human), { human: 'idle', ai: 'idle' }, ['SIGTERM']],
    ['the AI goes back to idle', () => obsidian.reset(ai), { human: 'idle', ai: 'idle' }, ['SIGTERM']],
    ['the human task is deleted', () => obsidian.delete(human), { human: 'gone', ai: 'gone' }, ['SIGTERM']],
    ['the AI is deleted', () => obsidian.delete(ai), { human: 'running', ai: 'gone' }, ['SIGTERM']],
    ['the human task moves to tomorrow', () => obsidian.moveToDate(human, '2026-12-17'), { human: 'gone', ai: 'gone' }, []],
    ['the AI moves to tomorrow', () => obsidian.moveToDate(ai, '2026-12-17'), { human: 'gone', ai: 'gone' }, []],
  ]

  describe.each(['human', 'ai'] as const)('started from the %s row', (startedFrom) => {
    describe.each(Object.keys(renames) as Renamed[])('%s renamed', (renamed) => {
      test.each(ends)('%s: each side ends as it should', async (_name, end, expected, killed) => {
        await begin(startedFrom)
        await renames[renamed]()
        expect(states()).toEqual({ human: 'running', ai: 'running' })
        expect(obsidian.children[0].killed).toEqual([])

        await end()

        expect(states()).toEqual(expected)
        expect(obsidian.children[0].killed).toEqual(killed)
        await obsidian.views[0].reloadTasksAndRestore()
        expect(states()).toEqual(expected)
      })

      test('the AI is deleted, and ■ then finishes the human task', async () => {
        await begin(startedFrom)
        await renames[renamed]()
        await obsidian.delete(ai)
        obsidian.children[0].exit(null, 'SIGTERM')
        await flush()

        await obsidian.stop(human)

        expect(states()).toEqual({ human: 'done', ai: 'gone' })
        expect(obsidian.log().map((entry) => entry.taskPath)).toEqual([human])
        expect(obsidian.timers()).toEqual([])
      })

      test('the AI is deleted and the human task is a routine: both rows go, and the note stays', async () => {
        await begin(startedFrom, undefined, 'humanRoutine')
        await renames[renamed]()

        await obsidian.delete(ai)

        expect(states()).toEqual({ human: 'gone', ai: 'gone' })
        expect(obsidian.children[0].killed).toEqual(['SIGTERM'])
        expect(obsidian.vault.files.has(human)).toBe(true)
        await obsidian.views[0].reloadTasksAndRestore()
        expect(states()).toEqual({ human: 'gone', ai: 'gone' })
      })
    })
  })

  test('both are logged with their whole time, under their new names', async () => {
    await begin('human')
    await renames.both()
    obsidian.wait(5)
    await aiExits()

    expect(obsidian.log().sort((a, b) => a.taskPath.localeCompare(b.taskPath))).toEqual([
      { taskPath: `${TASKS}/New review.md`, taskTitle: 'New review', durationSec: 900 },
      { taskPath: `${TASKS}/New write.md`, taskTitle: 'New write', durationSec: 900 },
    ])
    expect(obsidian.timers()).toEqual([])
  })

  test.each(['human', 'ai'] as const)(
    'moved to tomorrow after the rename and the window reloaded, they still end together (from the %s row)',
    async (startedFrom) => {
      await begin(startedFrom, 'terminal')
      await renames['the human task']()
      await obsidian.moveToDate(human, '2026-12-17')
      obsidian.wait(24 * 60)
      await obsidian.reload()
      expect(states()).toEqual({ human: 'running', ai: 'running' })

      await obsidian.stop(human)

      expect(states()).toEqual({ human: 'done', ai: 'done' })
    },
  )

  describe('after Obsidian reloads', () => {
    test.each(['nothing', 'the AI', 'the human task', 'both'] as const)(
      'the terminal AI is still the partner (%s renamed)',
      async (renamed) => {
        await begin('human', 'terminal')
        await renames[renamed]()
        await obsidian.reload()
        expect(states()).toEqual({ human: 'running', ai: 'running' })

        await obsidian.stop(human)

        expect(states()).toEqual({ human: 'done', ai: 'done' })
      },
    )

    test.each(['nothing', 'the AI', 'the human task', 'both'] as const)(
      'both go on after the AI was cut off, and end together with ■ (%s renamed)',
      async (renamed) => {
        await begin('human')
        await renames[renamed]()
        await obsidian.reload()
        expect(states()).toEqual({ human: 'running', ai: 'running' })

        await obsidian.stop(human)

        expect(states()).toEqual({ human: 'done', ai: 'done' })
        expect(obsidian.timers()).toEqual([])
      },
    )
  })

  test('both views end in the same state', async () => {
    await begin('ai')
    const second = await obsidian.openView()
    await renames['the human task']()
    await aiExits()
    await second.reloadTasksAndRestore()

    expect(obsidian.states(second)).toEqual({ 'New write': 'done', Review: 'done' })
    expect(states()).toEqual({ human: 'done', ai: 'done' })
  })

  describe('a new task takes the old title', () => {
    beforeEach(async () => {
      await begin('human')
      await renames['the human task']()
      obsidian.humanTask('Write', 'tc-other')
      await obsidian.views[0].reloadTasksAndRestore()
      await obsidian.play(HUMAN)
      expect(obsidian.states()).toEqual({ 'New write': 'running', Review: 'running', Write: 'running' })
    })

    test.each(['stop', 'reset', 'delete'] as const)('%s on it leaves the pair at work', async (operation) => {
      await obsidian[operation](HUMAN)

      expect(states()).toEqual({ human: 'running', ai: 'running' })
      expect(obsidian.children[0].killed).toEqual([])
    })

    test('the end of the pair leaves it running', async () => {
      await aiExits()

      expect(states()).toEqual({ human: 'done', ai: 'done' })
      expect(obsidian.states()).toMatchObject({ Write: 'running' })
    })

    test('■ on the renamed task stops its AI and leaves it running', async () => {
      await obsidian.stop(human)

      expect(obsidian.states()).toEqual({ 'New write': 'done', Review: 'done', Write: 'running' })
      expect(obsidian.children[0].killed).toEqual(['SIGTERM'])
    })
  })

  const remembered = () => obsidian.manager.getRuns().map((run) => run.linkedInstanceId)

  test.each(['nothing', 'the human task'] as const)(
    'a second row of the AI is the AI of the pair as well (%s renamed)',
    async (renamed) => {
      await begin('human')
      await renames[renamed]()
      const second = await obsidian.duplicate(ai)
      await obsidian.views[0].startInstance(second)
      await obsidian.views[0].stopInstance(second)
      await flush()

      expect(states()).toMatchObject({ human: 'done' })
      expect(remembered()).toEqual([undefined])
      expect(obsidian.children[0].killed).toEqual(['SIGTERM'])
    },
  )

  test('the AI at work is remembered, not an earlier one of the same note', async () => {
    await begin('human')
    await obsidian.reset(human)
    obsidian.children[0].exit(null, 'SIGTERM')
    await flush()
    await obsidian.play(human)
    await renames['the human task']()

    expect(remembered()).toEqual([undefined, expect.stringContaining('Write.md')])
  })

  test('a human task that is not timed is not remembered', async () => {
    obsidian = new Obsidian()
    ai = obsidian.linkedRoutine('Review', 'tc-review', 'Write')
    await obsidian.openView()
    await obsidian.play(ai)
    human = obsidian.humanTask('Write', 'tc-write')
    await obsidian.views[0].reloadTasksAndRestore()
    await renames['the human task']()

    expect(states()).toEqual({ human: 'idle', ai: 'running' })
    expect(remembered()).toEqual([undefined])
  })

  describe('once the pair is over', () => {
    test('what was left of it does not count for another row of the AI', async () => {
      await begin('ai')
      await renames['the human task']()
      const [run] = obsidian.manager.getRuns()
      const left = run.linkedInstanceId
      await aiExits()
      const second = await obsidian.duplicate(ai)
      obsidian.manager.linkTimer(run.id, left)
      const other = obsidian.humanTask('Other', 'tc-other')
      obsidian.vault.note(other, { ...obsidian.vault.frontmatter(other), title: 'Write' })
      await obsidian.views[0].reloadTasksAndRestore()
      const row = obsidian.views[0].taskInstances.find((inst) => inst.instanceId === second.instanceId)
      if (!row) throw new Error('No second row')
      await obsidian.views[0].startInstance(row)
      await flush()

      expect(obsidian.row(other).state).toBe('running')
    })

    test.each(ends.slice(0, 7))('%s: nothing of it is remembered', async (_name, end) => {
      await begin('ai')
      await renames['the human task']()
      expect(remembered()).toEqual([expect.stringContaining('Write.md')])

      await end()

      expect(remembered().filter(Boolean)).toEqual([])
    })

    test('a later start of either side is on its own, even with the memory left behind', async () => {
      await begin('ai')
      await renames['the human task']()
      const [run] = obsidian.manager.getRuns()
      const left = run.linkedInstanceId
      await aiExits()
      await obsidian.reset(human)
      await obsidian.reset(ai)
      obsidian.manager.linkTimer(run.id, left)
      // As the idle row of the first timer was: a same-day id is the same id.
      obsidian.row(human).instanceId = left ?? ''

      await obsidian.play(human)
      await obsidian.play(ai)
      await obsidian.stop(human)

      expect(states()).toEqual({ human: 'done', ai: 'running' })
      expect(obsidian.children[1].killed).toEqual([])
    })
  })

  describe('renamed while the AI is still getting ready', () => {
    /** ▶ on the human task; the AI gets no further than reading its prompt until it may. */
    const beginSlowly = async (humanIs: HumanIs = 'humanTask') => {
      obsidian = new Obsidian()
      human = obsidian[humanIs]('Write', 'tc-write')
      ai = obsidian.linkedRoutine('Review', 'tc-review', 'Write')
      await obsidian.openView()
      const { vault } = obsidian.vault.app
      const read = vault.cachedRead.bind(vault)
      let goOn: () => void = () => undefined
      const held = new Promise<void>((resolve) => (goOn = resolve))
      jest.spyOn(vault, 'cachedRead').mockImplementation(async (file) => {
        await held
        return read(file)
      })
      const starting = obsidian.views[0].startInstance(obsidian.row(human))
      await flush()
      expect(states().human).toBe('running')
      expect(obsidian.children).toHaveLength(0)
      return { goOn, started: () => starting.then(flush) }
    }

    describe.each(['the AI', 'the human task', 'both', 'the human task twice', 'the human task and back'] as const)(
      '%s renamed',
      (renamed) => {
        test.each(ends.slice(0, 7))('%s: each side ends as it should', async (_name, end, expected, killed) => {
          const slow = await beginSlowly()
          slow.goOn()
          await renames[renamed]()
          await slow.started()
          expect(states()).toEqual({ human: 'running', ai: 'running' })
          expect(obsidian.children[0].killed).toEqual([])

          await end()

          expect(states()).toEqual(expected)
          expect(obsidian.children[0].killed).toEqual(killed)
          expect(remembered().filter(Boolean)).toEqual([])
        })

        test('the AI is deleted and the human task is a routine: both rows go', async () => {
          const slow = await beginSlowly('humanRoutine')
          slow.goOn()
          await renames[renamed]()
          await slow.started()

          await obsidian.delete(ai)

          expect(states()).toEqual({ human: 'gone', ai: 'gone' })
          expect(obsidian.children[0].killed).toEqual(['SIGTERM'])
          expect(remembered().filter(Boolean)).toEqual([])
        })
      },
    )

    test('a human task stopped before its AI is ready is not paired with a later AI', async () => {
      const slow = await beginSlowly()
      await renames['the human task']()
      await obsidian.stop(human)
      slow.goOn()
      await slow.started()
      expect(obsidian.children).toHaveLength(0)
      await obsidian.reset(human)
      await obsidian.play(ai)
      await obsidian.play(human)
      expect(states()).toEqual({ human: 'running', ai: 'running' })

      await obsidian.stop(human)

      expect(states()).toEqual({ human: 'done', ai: 'running' })
      expect(obsidian.children.map((child) => child.killed)).toEqual([[]])
    })
  })

  test('a start that is refused does not part the pair at work', async () => {
    await begin('human')
    await renames['the human task']()
    const copy = obsidian.linkedRoutine('Review copy', 'tc-review', 'Nothing')
    await obsidian.views[0].reloadTasksAndRestore()
    await obsidian.play(copy)
    expect(obsidian.row(copy).state).toBe('idle')
    expect(remembered()).toEqual([expect.stringContaining('Write.md')])
    await obsidian.stop(human)

    expect(states()).toEqual({ human: 'done', ai: 'done' })
  })

  test('the pair is still known when Obsidian goes down right after the rename', async () => {
    await begin('human', 'terminal')
    await renames['the human task']()
    await obsidian.reload({ crash: true })
    await obsidian.stop(human)

    expect(states()).toEqual({ human: 'done', ai: 'done' })
  })

  test('only a pair at work is remembered, and only when the human side is renamed', async () => {
    await begin('ai')
    await rename(obsidian.humanTask('Elsewhere', 'tc-elsewhere'), 'Elsewhere 2')
    await renames['the AI']()
    expect(obsidian.manager.getRuns().map((run) => run.linkedInstanceId)).toEqual([undefined])
    await aiExits()
    await renames['the human task']()
    expect(obsidian.manager.getRuns().map((run) => run.linkedInstanceId)).toEqual([undefined])
    expect(AI).not.toBe(ai)
  })
})
