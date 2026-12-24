import type { TaskInstance } from '@/types'
import { flush } from './aiRunTurnsHarness'
import { Obsidian, TASKS } from './renamedNoteHarness'

const note = (name: string) => `${TASKS}/${name}.md`
const WRITE = note('Write')
const REVIEW = note('Review')
const THIRD = '2026-12-18'

const hows = [
  'not renamed',
  'renamed and back',
  'renamed and back, window reloaded',
  'renamed, a new note takes the title',
] as const
type How = (typeof hows)[number]

/** A pair renamed yesterday whose AI is still at work says nothing about the rows of today (LEV-572). */
describe('the day after the human task of a linked pair was renamed', () => {
  let obsidian: Obsidian

  afterEach(() => {
    obsidian.closeViews()
    jest.useRealTimers()
    jest.restoreAllMocks()
  })

  const routine = (name: string, taskId: string) =>
    obsidian.vault.note(note(name), {
      tags: ['task'], taskId, isRoutine: true, routine_type: 'daily', routine_interval: 1, routine_enabled: true,
      routine_start: '2026-12-16',
    })

  /** Yesterday's AI is still at work, and only the timers of today are made: that of the AI with a start time typed in. */
  const startOnlyTodaysTimers = async (view = obsidian.views[0]): Promise<void> => {
    await obsidian.play(WRITE, view)
    const { taskTimeController } = view as unknown as {
      taskTimeController: { transitionToRunningWithStart(inst: TaskInstance, time: string): Promise<void> }
    }
    await taskTimeController.transitionToRunningWithStart(obsidian.row(REVIEW, view), new Date().toTimeString().slice(0, 5))
    await flush()
  }

  const until = {
    yesterdayIsOver: async (how: How) => {
      obsidian = new Obsidian('terminal')
      routine('Write', 'tc-write')
      obsidian.linkedRoutine('Review', 'tc-review', 'Write')
      await obsidian.openView()
      await obsidian.play(WRITE)
      obsidian.wait(10)
      expect(obsidian.states()).toEqual({ Review: 'running', Write: 'running' })
      if (how !== 'not renamed') await obsidian.vault.rename(WRITE, note('Wrote'))
      if (how.startsWith('renamed and back')) await obsidian.vault.rename(note('Wrote'), WRITE)
      obsidian.wait(24 * 60)
      if (how === 'renamed, a new note takes the title') routine('Write', 'tc-new')
    },
    bothAreAtWorkToday: async (how: How) => {
      await until.yesterdayIsOver(how)
      if (how.endsWith('reloaded')) {
        await obsidian.reload()
      } else {
        obsidian.closeViews()
        await obsidian.openView()
      }
      await startOnlyTodaysTimers()
      obsidian.wait(3)
      expect(today()).toEqual({ human: 'running', ai: 'running' })
    },
  }
  const today = (view = obsidian.views[0]) => {
    const { Write, Review } = obsidian.states(view)
    return { human: Write ?? 'gone', ai: Review ?? 'gone' }
  }
  const aiExits = async (n = 0) => {
    obsidian.children[n].say({})
    obsidian.children[n].exit(0)
    await flush()
  }

  const operations: Array<[string, () => Promise<void>, { human: string; ai: string }]> = [
    ['■ on the AI', () => obsidian.stop(REVIEW), { human: 'done', ai: 'done' }],
    ['■ on the human task', () => obsidian.stop(WRITE), { human: 'done', ai: 'done' }],
    ['the AI ends on its own', () => aiExits(), { human: 'done', ai: 'done' }],
    ['the AI goes back to idle', () => obsidian.reset(REVIEW), { human: 'idle', ai: 'idle' }],
    ['the human task goes back to idle', () => obsidian.reset(WRITE), { human: 'idle', ai: 'idle' }],
    ['the human task is deleted', () => obsidian.delete(WRITE), { human: 'gone', ai: 'gone' }],
    ['the AI moves to tomorrow', () => obsidian.moveToDate(REVIEW, THIRD), { human: 'gone', ai: 'gone' }],
  ]

  describe.each(hows)('%s', (how) => {
    test.each(operations)('%s: both sides of today go the same way', async (_name, operate, expected) => {
      await until.bothAreAtWorkToday(how)

      await operate()

      expect(today()).toEqual(expected)
      await obsidian.views[0].reloadTasksAndRestore()
      expect(today()).toEqual(expected)
    })
  })

  describe('what ends the pair of yesterday', () => {
    const yesterday = (view = obsidian.views[0]) => {
      const { Write, Wrote, Review } = obsidian.states(view)
      return { human: Wrote ?? Write, ai: Review }
    }
    const humanOf = (how: How) => (how === 'renamed, a new note takes the title' ? note('Wrote') : WRITE)
    const ends: Array<[string, (how: How) => Promise<void>, string]> = [
      ['the AI ends on its own', () => aiExits(), 'done'],
      ['■ on its human task', (how) => obsidian.stop(humanOf(how), obsidian.views[0]), 'running'],
      ['■ on its AI', () => obsidian.stop(REVIEW, obsidian.views[0]), 'running'],
    ]
    const inWindow = hows.filter((how) => !how.endsWith('reloaded'))

    describe.each(inWindow)('%s, with a view on each day', (how) => {
      test.each(ends)('%s: it is over, and the pair of today is as it would be', async (_name, end, left) => {
        await until.yesterdayIsOver(how)
        obsidian.closeViews()
        const before = await obsidian.openView(new Date(2026, 11, 16))
        const now = await obsidian.openView()
        await startOnlyTodaysTimers(now)

        await end(how)
        await before.reloadTasksAndRestore()
        await now.reloadTasksAndRestore()

        expect(yesterday(before)).toEqual({ human: 'done', ai: 'done' })
        expect(today(now)).toEqual({ human: left, ai: left })
      })
    })

    test.each(inWindow)('%s, its human task stopped by a link while today is on screen: its AI goes on', async (how) => {
      await until.yesterdayIsOver(how)
      obsidian.closeViews()
      const now = await obsidian.openView()

      await now.stopTaskTimersForRequest(humanOf(how))

      expect(obsidian.children[0].killed).toEqual([])
      expect(today(now)).toEqual({ human: 'idle', ai: 'idle' })
      expect(obsidian.timers().map((timer) => timer.taskPath)).toEqual([REVIEW])
    })

    test.each(inWindow)('%s, its AI ends while another day is on screen: both timers wait on their day', async (how) => {
      await until.yesterdayIsOver(how)
      obsidian.closeViews()
      await obsidian.openView(new Date(2026, 11, 18))

      await aiExits()
      obsidian.closeViews()
      await obsidian.openView(new Date(2026, 11, 16))

      expect(yesterday()).toEqual({ human: 'running', ai: 'running' })
    })
  })
})
