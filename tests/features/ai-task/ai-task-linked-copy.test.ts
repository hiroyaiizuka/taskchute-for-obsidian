import type { TaskInstance } from '@/types'
import { flush } from './aiRunTurnsHarness'
import { Obsidian, TASKS } from './renamedNoteHarness'

const HUMAN = `${TASKS}/Write.md`
const AI = `${TASKS}/Review.md`
const TODAY = '2026-12-16'
const TOMORROW = '2026-12-17'

type Side = 'human' | 'AI'
const pathOf = { human: HUMAN, AI }
const other = { human: 'AI', AI: 'human' } as const

interface ViewInternals {
  deleteTask(inst: TaskInstance): Promise<void>
  taskScheduleController: { moveTaskToDate(inst: TaskInstance, date: string): Promise<boolean> }
  taskTimeController: { transitionToRunningWithStart(inst: TaskInstance, start: string): Promise<void> }
}

describe('a row of a linked pair is deleted or moved (LEV-665)', () => {
  let obsidian: Obsidian

  const view = () => obsidian.views[0] as unknown as ViewInternals
  const removals = {
    deleted: (row: TaskInstance) => view().deleteTask(row),
    'moved to tomorrow': (row: TaskInstance) => view().taskScheduleController.moveTaskToDate(row, TOMORROW),
  }
  type Removal = keyof typeof removals
  const remove = async (how: Removal, row: TaskInstance) => {
    await removals[how](row)
    await flush()
    await obsidian.views[0].reloadTasksAndRestore()
  }

  const statesOf = (side: Side) =>
    obsidian.rows().filter((row) => row.path === pathOf[side]).map((row) => row.state)
  /** Everything a person can lose of one side: its rows, its records, its note and its AI at work. */
  const sideNow = (side: Side) => ({
    rows: statesOf(side),
    log: obsidian.log(TODAY).filter((entry) => entry.taskPath === pathOf[side]),
    note: obsidian.vault.files.get(pathOf[side])?.text,
    timers: obsidian.timers().filter((timer) => timer.taskPath === pathOf[side]),
    ...(side === 'AI' ? { runs: obsidian.ais(), killed: obsidian.children.map((child) => [...child.killed]) } : {}),
  })

  const create = {
    human: () => obsidian.humanTask('Write', 'tc-write'),
    AI: () => obsidian.linkedRoutine('Review', 'tc-review', 'Write'),
  }
  const start = async (...sides: Side[]) => {
    obsidian = new Obsidian()
    for (const side of sides) create[side]()
    await obsidian.openView()
    await obsidian.play(pathOf[sides[0]])
    obsidian.wait(10)
  }
  const finish = async (side: Side) => {
    await obsidian.stop(pathOf[side])
    for (const child of obsidian.children) child.exit(null, 'SIGTERM')
    await flush()
  }

  afterEach(() => {
    obsidian.closeViews()
    jest.useRealTimers()
    jest.restoreAllMocks()
  })

  const cases = (['deleted', 'moved to tomorrow'] as const).flatMap((how) =>
    (['human', 'AI'] as const).flatMap((side) =>
      (['running', 'done'] as const).map((partner) => [side, how, partner] as const)))

  test.each(cases)('a copy of the %s row that was never started is %s: the pair stays %s', async (side, how, state) => {
    await start('human', 'AI')
    if (state === 'done') await finish('human')
    const before = { human: sideNow('human'), AI: sideNow('AI') }
    expect(before).toMatchObject({ human: { rows: [state] }, AI: { rows: [state] } })
    const copy = await obsidian.duplicate(pathOf[side])
    expect(statesOf(side)).toHaveLength(2)

    await remove(how, copy)

    expect({ human: sideNow('human'), AI: sideNow('AI') }).toEqual(before)
  })

  // The other note is made after the work was done, so only one side has any.
  test.each(cases)('the %s row itself, never started, is %s: the other side stays %s', async (side, how, state) => {
    const partner = other[side]
    await start(partner)
    if (state === 'done') await finish(partner)
    create[side]()
    await obsidian.views[0].reloadTasksAndRestore()
    const before = sideNow(partner)
    expect(before.rows).toEqual([state])
    expect(statesOf(side)).toEqual(['idle'])

    await remove(how, obsidian.row(pathOf[side]))

    expect(sideNow(partner)).toEqual(before)
    expect(statesOf(side)).toEqual([])
  })

  test.each(['deleted', 'moved to tomorrow'] as const)(
    'the human task is at work again and its AI is done: a copy of the AI is %s, and the human task goes on',
    async (how) => {
      await start('human', 'AI')
      await finish('human')
      // With the AI tasks switched off, the human task goes back to work alone.
      const { aiTaskManager } = obsidian.plugin
      obsidian.plugin.aiTaskManager = undefined
      await view().taskTimeController.transitionToRunningWithStart(obsidian.row(HUMAN), '09:00')
      obsidian.plugin.aiTaskManager = aiTaskManager
      await flush()
      const before = { human: sideNow('human'), AI: sideNow('AI') }
      expect(before).toMatchObject({ human: { rows: ['running'] }, AI: { rows: ['done'] } })

      await remove(how, await obsidian.duplicate(AI))

      expect({ human: sideNow('human'), AI: sideNow('AI') }).toEqual(before)
    },
  )

  test('the human task was renamed at work and a copy of the AI is deleted: ■ on the AI still finishes both', async () => {
    await start('human', 'AI')
    const renamed = `${TASKS}/New write.md`
    await obsidian.vault.rename(HUMAN, renamed)

    await remove('deleted', await obsidian.duplicate(AI))
    expect(obsidian.states()).toEqual({ 'New write': 'running', Review: 'running' })
    await obsidian.stop(AI)

    expect(obsidian.states()).toEqual({ 'New write': 'done', Review: 'done' })
    expect(obsidian.timers()).toEqual([])
  })

  describe('rows in the same state still go together', () => {
    // Deleting the AI takes the human task along only when that is a routine (LEV-673).
    const openPair = async (deleted: Side) => {
      obsidian = new Obsidian()
      if (deleted === 'AI') obsidian.humanRoutine('Write', 'tc-write')
      else create.human()
      create.AI()
      await obsidian.openView()
    }

    test.each(['human', 'AI'] as const)('neither was started and the %s row is deleted', async (side) => {
      await openPair(side)

      await remove('deleted', obsidian.row(pathOf[side]))

      expect(obsidian.rows()).toEqual([])
    })

    test.each(['human', 'AI'] as const)('both are at work and the %s row is deleted', async (side) => {
      await openPair(side)
      await obsidian.play(HUMAN)
      obsidian.wait(10)

      await remove('deleted', obsidian.row(pathOf[side]))

      expect(obsidian.rows()).toEqual([])
      expect(obsidian.children[0].killed).toEqual(['SIGTERM'])
    })

    test('both are done and the human row is deleted', async () => {
      await start('human', 'AI')
      await finish('human')
      expect(obsidian.log()).toHaveLength(2)

      await remove('deleted', obsidian.row(HUMAN))

      expect(obsidian.rows()).toEqual([])
      expect(obsidian.log()).toEqual([])
    })
  })
})
