import { flush } from './aiRunTurnsHarness'
import { Obsidian, TASKS } from './renamedNoteHarness'

const HUMAN = `${TASKS}/Write.md`
const AI = `${TASKS}/Review.md`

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
  const begin = async (startedFrom: 'human' | 'ai', mode?: 'headless' | 'terminal') => {
    obsidian = new Obsidian(mode)
    human = obsidian.humanTask('Write', 'tc-write')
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
    ['the AI is deleted', () => obsidian.delete(ai), { human: 'gone', ai: 'gone' }, ['SIGTERM']],
    ['the human task moves to tomorrow', () => obsidian.moveToDate(human, '2026-12-17'), { human: 'gone', ai: 'gone' }, []],
    ['the AI moves to tomorrow', () => obsidian.moveToDate(ai, '2026-12-17'), { human: 'gone', ai: 'gone' }, []],
  ]

  describe.each(['human', 'ai'] as const)('started from the %s row', (startedFrom) => {
    describe.each(Object.keys(renames) as Renamed[])('%s renamed', (renamed) => {
      test.each(ends)('%s: both sides go the same way', async (_name, end, expected, killed) => {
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
      'a conversation that was cut off finishes both (%s renamed)',
      async (renamed) => {
        await begin('human')
        await renames[renamed]()
        await obsidian.reload()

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

  describe('once the pair is over', () => {
    const remembered = () => obsidian.manager.getRuns().map((run) => run.linkedInstanceId)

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

  test('only a pair at work is remembered, and only when the human side is renamed', async () => {
    await begin('ai')
    await renames['the AI']()
    expect(obsidian.manager.getRuns().map((run) => run.linkedInstanceId)).toEqual([undefined])
    await aiExits()
    await renames['the human task']()
    expect(obsidian.manager.getRuns().map((run) => run.linkedInstanceId)).toEqual([undefined])
    expect(AI).not.toBe(ai)
  })
})
