import type { TaskChuteView } from '@/features/core/views/TaskChuteView'
import type { TaskInstance } from '@/types'
import { flush } from './aiRunTurnsHarness'
import { Obsidian, TASKS } from './renamedNoteHarness'

const RENAMED = `${TASKS}/Renamed.md`

describe('dual-running AI task timers after the AI finishes on its own (LEV-590)', () => {
  let obsidian: Obsidian

  afterEach(() => {
    obsidian?.closeViews()
    jest.useRealTimers()
    jest.restoreAllMocks()
  })

  const playInstance = async (inst: TaskInstance, view = obsidian.views[0]): Promise<void> => {
    await view.startInstance(inst)
    await flush()
  }

  const stopInstance = async (inst: TaskInstance, view = obsidian.views[0]): Promise<void> => {
    await view.stopInstance(inst)
    await flush()
  }

  /** Yesterday's AI is still at work, and only the timer of today is made: with a start time typed in. */
  const startOnlyTodaysTimer = async (path: string, view: TaskChuteView): Promise<void> => {
    const { taskTimeController } = view as unknown as {
      taskTimeController: { transitionToRunningWithStart(inst: TaskInstance, time: string): Promise<void> }
    }
    await taskTimeController.transitionToRunningWithStart(obsidian.row(path, view), new Date().toTimeString().slice(0, 5))
    await flush()
  }

  const rowsFor = (path: string, view = obsidian.views[0]): TaskInstance[] =>
    view.taskInstances.filter((inst) => inst.task.path === path)

  describe.each(['headless', 'terminal'] as const)('scenario 1: original row and duplicate (%s)', (mode) => {
    test.each(['original-first', 'duplicate-first'] as const)(
      'both timers survive reload and log their durations on stop (%s)',
      async (order) => {
        obsidian = new Obsidian(mode)
        const note = obsidian.aiTask('Report', 'tc-report')
        await obsidian.openView()
        const duplicate = await obsidian.duplicate(note)
        const original = rowsFor(note).find((inst) => inst !== duplicate)!

        const first = order === 'original-first' ? original : duplicate
        const second = order === 'original-first' ? duplicate : original

        await playInstance(first)
        obsidian.wait(5)
        await playInstance(second)
        obsidian.wait(3)
        expect(obsidian.children).toHaveLength(1)

        obsidian.children[0].exit(0)
        await flush()
        obsidian.wait(2)

        await obsidian.views[0].reloadTasksAndRestore()
        expect(rowsFor(note).map((inst) => inst.state)).toEqual(['running', 'running'])

        await obsidian.reload()
        const restored = rowsFor(note)
        expect(restored.map((inst) => inst.state)).toEqual(['running', 'running'])
        expect(obsidian.timers()).toHaveLength(2)

        const sortedByStart = [...restored].sort(
          (a, b) => (a.startTime?.getTime() ?? 0) - (b.startTime?.getTime() ?? 0),
        )
        await stopInstance(sortedByStart[0])
        obsidian.wait(1)
        await stopInstance(sortedByStart[1])

        expect(rowsFor(note).map((inst) => inst.state)).toEqual(['done', 'done'])
        expect(obsidian.timers()).toEqual([])
        expect(obsidian.log()).toEqual([
          { taskPath: note, taskTitle: 'Report', durationSec: 10 * 60 },
          { taskPath: note, taskTitle: 'Report', durationSec: 6 * 60 },
        ])
      },
    )
  })

  describe.each(['headless', 'terminal'] as const)('scenario 2: cross-day routine (%s)', (mode) => {
    test('yesterday and today timers both survive reload after AI ends and each logs on its own date', async () => {
      obsidian = new Obsidian(mode)
      const yesterdayKey = obsidian.today
      const yesterdayDate = new Date()
      const note = obsidian.aiTask('DailyAI', 'tc-daily', {
        isRoutine: true,
        routine_type: 'daily',
        routine_interval: 1,
        routine_enabled: true,
        routine_start: yesterdayKey,
      })
      const yesterdayView = await obsidian.openView(yesterdayDate)
      await obsidian.play(note, yesterdayView)

      // Move past midnight into the next day while the AI is still running.
      obsidian.wait(16 * 60)
      const todayKey = obsidian.today
      expect(todayKey).not.toBe(yesterdayKey)

      const todayView = await obsidian.openView(new Date())
      expect(obsidian.states(todayView)).toEqual({ DailyAI: 'idle' })
      await startOnlyTodaysTimer(note, todayView)
      expect(obsidian.children).toHaveLength(1)
      obsidian.wait(5)

      obsidian.children[0].exit(0)
      await flush()
      obsidian.wait(2)

      // Reload both today's view and a full Obsidian reload.
      await todayView.reloadTasksAndRestore()
      expect(obsidian.states(todayView)).toEqual({ DailyAI: 'running' })
      expect(obsidian.timers().map((timer) => timer.date).sort()).toEqual([yesterdayKey, todayKey])

      await obsidian.reload()
      const reloadedToday = obsidian.views[0]
      expect(obsidian.states(reloadedToday)).toEqual({ DailyAI: 'running' })
      const reloadedYesterday = await obsidian.openView(yesterdayDate)
      expect(obsidian.states(reloadedYesterday)).toEqual({ DailyAI: 'running' })

      await obsidian.stop(note, reloadedToday)
      obsidian.wait(1)
      await obsidian.stop(note, reloadedYesterday)

      expect(obsidian.states(reloadedToday)).toEqual({ DailyAI: 'done' })
      expect(obsidian.states(reloadedYesterday)).toEqual({ DailyAI: 'done' })
      expect(obsidian.timers()).toEqual([])
      expect(obsidian.log(todayKey)).toEqual([
        { taskPath: note, taskTitle: 'DailyAI', durationSec: 7 * 60 },
      ])
      expect(obsidian.log(yesterdayKey)).toEqual([
        { taskPath: note, taskTitle: 'DailyAI', durationSec: (16 * 60 + 8) * 60 },
      ])
    })
  })

  describe('scenario 3: follow-up on duplicate while original row is started', () => {
    test.each(['duplicate-stopped', 'duplicate-running'] as const)(
      'original row timer survives reload after follow-up ends (%s)',
      async (duplicateState) => {
        obsidian = new Obsidian('headless')
        const note = obsidian.aiTask('Report', 'tc-report')
        await obsidian.openView()
        const duplicate = await obsidian.duplicate(note)
        const original = rowsFor(note).find((inst) => inst !== duplicate)!

        await playInstance(duplicate)
        obsidian.wait(2)
        obsidian.children[0].say({ text: 'turn 1' })
        obsidian.children[0].exit(0)
        await flush()

        if (duplicateState === 'duplicate-stopped') {
          await stopInstance(duplicate)
          expect(duplicate.state).toBe('done')
        }

        const [run] = obsidian.manager.getRuns()
        obsidian.wait(3)
        await obsidian.manager.followUp(run.id, 'continue')
        obsidian.wait(1)
        await playInstance(original)
        expect(obsidian.children).toHaveLength(2)

        obsidian.wait(4)
        obsidian.children[1].say({ text: 'turn 2' })
        obsidian.children[1].exit(0)
        await flush()
        obsidian.wait(2)

        await obsidian.views[0].reloadTasksAndRestore()
        await obsidian.reload()

        const restored = rowsFor(note)
        const restoredRunning = restored.filter((inst) => inst.state === 'running')
        if (duplicateState === 'duplicate-stopped') {
          expect(restoredRunning).toHaveLength(1)
          await stopInstance(restoredRunning[0])
          expect(obsidian.log()).toEqual([
            { taskPath: note, taskTitle: 'Report', durationSec: 2 * 60 },
            { taskPath: note, taskTitle: 'Report', durationSec: 6 * 60 },
          ])
        } else {
          expect(restoredRunning).toHaveLength(2)
          const sorted = [...restoredRunning].sort(
            (a, b) => (a.startTime?.getTime() ?? 0) - (b.startTime?.getTime() ?? 0),
          )
          await stopInstance(sorted[0])
          await stopInstance(sorted[1])
          expect(obsidian.log()).toEqual([
            { taskPath: note, taskTitle: 'Report', durationSec: 12 * 60 },
            { taskPath: note, taskTitle: 'Report', durationSec: 6 * 60 },
          ])
        }
        expect(obsidian.timers()).toEqual([])
      },
    )
  })

  describe('boundary cases: interruptions, renames, and older manager', () => {
    test.each([{}, { loseAiRuns: true }])('both timers go on when the AI is cut off (%j)', async (how) => {
      obsidian = new Obsidian('headless')
      const note = obsidian.aiTask('Report', 'tc-report')
      await obsidian.openView()
      const duplicate = await obsidian.duplicate(note)
      const original = rowsFor(note).find((inst) => inst !== duplicate)!

      await playInstance(original)
      obsidian.wait(2)
      await playInstance(duplicate)

      const timers = obsidian.timers()
      await obsidian.reload(how)
      expect(rowsFor(note).map((inst) => inst.state)).toEqual(['running', 'running'])
      expect(obsidian.timers()).toEqual(timers)
    })

    test('both timers survive rename after AI ends, and a new note at the old path does not inherit the run', async () => {
      obsidian = new Obsidian('headless')
      const note = obsidian.aiTask('Report', 'tc-report')
      await obsidian.openView()
      const duplicate = await obsidian.duplicate(note)
      const original = rowsFor(note).find((inst) => inst !== duplicate)!

      await playInstance(original)
      obsidian.wait(2)
      await playInstance(duplicate)
      obsidian.wait(2)
      obsidian.children[0].exit(0)
      await flush()

      await obsidian.vault.rename(note, RENAMED)
      await obsidian.reload()
      expect(rowsFor(RENAMED).map((inst) => inst.state)).toEqual(['running', 'running'])

      // A brand-new note created at the old path must never adopt the ended run.
      obsidian.aiTask('Report', 'tc-new')
      expect(obsidian.manager.hasTaskRunLifecycle(note)).toBe(false)
    })

    test('an older AiTaskManager kept across hot reload raises no errors when the rows are read again', async () => {
      obsidian = new Obsidian('headless')
      const note = obsidian.aiTask('Report', 'tc-report')
      await obsidian.openView()
      const duplicate = await obsidian.duplicate(note)
      const original = rowsFor(note).find((inst) => inst !== duplicate)!

      await playInstance(original)
      obsidian.wait(1)
      await playInstance(duplicate)
      obsidian.children[0].exit(0)
      await flush()

      obsidian.keepOlderManager()
      await expect(obsidian.views[0].reloadTasksAndRestore()).resolves.toBeUndefined()
    })
  })
})
