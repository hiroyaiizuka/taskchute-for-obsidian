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

  const duplicateOn = async (path: string, view = obsidian.views[0]): Promise<TaskInstance> => {
    const second = await (
      view as unknown as {
        duplicateInstance(inst: TaskInstance, quiet: boolean): Promise<TaskInstance | undefined>
      }
    ).duplicateInstance(obsidian.row(path, view), true)
    if (!second) throw new Error('No duplicate row created')
    return second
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
      await obsidian.play(note, todayView)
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

  describe('boundary cases: true orphans, interruptions, renames, and older manager', () => {
    test.each(['valid-first', 'orphan-first'] as const)(
      'cleans up only a true post-exit orphan while keeping the legitimate timer and yesterday timer (%s)',
      async (order) => {
        obsidian = new Obsidian('terminal')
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

        obsidian.wait(16 * 60)
        const todayKey = obsidian.today
        const todayView = await obsidian.openView(new Date())
        const dup = await duplicateOn(note, todayView)
        const todayOrig = rowsFor(note, todayView).find((inst) => inst !== dup)!
        const validToday = order === 'valid-first' ? todayOrig : dup
        const orphanToday = order === 'valid-first' ? dup : todayOrig

        await playInstance(validToday, todayView)
        obsidian.wait(3)
        obsidian.children[0].exit(0)
        await flush()

        // Forge a post-exit orphan timer started after the AI had already ended.
        obsidian.wait(5)
        const orphanStart = new Date()
        const existingTimers = obsidian.timers()
        await obsidian.vault.adapter.write(
          'TaskChute/Log/running-task.json',
          JSON.stringify([
            ...existingTimers,
            {
              date: todayKey,
              taskTitle: 'DailyAI',
              taskPath: note,
              startTime: orphanStart.toISOString(),
              slotKey: orphanToday.slotKey,
              instanceId: orphanToday.instanceId,
              isRoutine: true,
              taskId: 'tc-daily',
            },
          ]),
        )

        await obsidian.reload()
        const reloadedToday = obsidian.views[0]
        const todayRows = rowsFor(note, reloadedToday)
        expect(todayRows.filter((inst) => inst.state === 'running')).toHaveLength(1)
        expect(todayRows.filter((inst) => inst.state === 'idle')).toHaveLength(1)
        expect(todayRows.find((inst) => inst.state === 'running')?.instanceId).toBe(validToday.instanceId)
        expect(todayRows.find((inst) => inst.state === 'idle')?.instanceId).toBe(orphanToday.instanceId)

        // Yesterday's legitimate timer must remain untouched in running-task.json.
        expect(obsidian.timers().map((timer) => timer.date).sort()).toEqual([yesterdayKey, todayKey])
        const reloadedYesterday = await obsidian.openView(yesterdayDate)
        expect(obsidian.states(reloadedYesterday)).toEqual({ DailyAI: 'running' })
      },
    )

    test('interrupted AI run still resets both dual-running rows to idle', async () => {
      obsidian = new Obsidian('headless')
      const note = obsidian.aiTask('Report', 'tc-report')
      await obsidian.openView()
      const duplicate = await obsidian.duplicate(note)
      const original = rowsFor(note).find((inst) => inst !== duplicate)!

      await playInstance(original)
      obsidian.wait(2)
      await playInstance(duplicate)

      // Headless reload turns the active run into interrupted.
      await obsidian.reload()
      expect(rowsFor(note).map((inst) => inst.state)).toEqual(['idle', 'idle'])
      expect(obsidian.timers()).toEqual([])
    })

    test('lost AI run snapshot still resets both dual-running rows to idle', async () => {
      obsidian = new Obsidian('terminal')
      const note = obsidian.aiTask('Report', 'tc-report')
      await obsidian.openView()
      const duplicate = await obsidian.duplicate(note)
      const original = rowsFor(note).find((inst) => inst !== duplicate)!

      await playInstance(original)
      obsidian.wait(2)
      await playInstance(duplicate)

      await obsidian.reload({ loseAiRuns: true })
      expect(rowsFor(note).map((inst) => inst.state)).toEqual(['idle', 'idle'])
      expect(obsidian.timers()).toEqual([])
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
      const secondStartedAt = duplicate.startTime!.getTime()
      obsidian.wait(2)
      obsidian.children[0].exit(0)
      await flush()

      await obsidian.vault.rename(note, RENAMED)
      await obsidian.reload()
      expect(rowsFor(RENAMED).map((inst) => inst.state)).toEqual(['running', 'running'])

      // A brand-new note created at the old path must never adopt the ended run.
      obsidian.aiTask('Report', 'tc-new')
      expect(
        obsidian.manager.hasTaskRunLifecycle(note, {
          instanceId: 'new-note-orphan',
          timerStartedAt: secondStartedAt,
          taskId: 'tc-new',
        }),
      ).toBe(false)
      expect(
        obsidian.manager.hasTaskRunLifecycle(note, {
          instanceId: 'new-note-orphan',
          timerStartedAt: secondStartedAt,
        }),
      ).toBe(false)
    })

    test('an older AiTaskManager kept across hot reload raises no errors during reconciliation', async () => {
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

    test('two mounted views reconcile a mixed valid + orphan pair without idling the valid row', async () => {
      obsidian = new Obsidian('terminal')
      const note = obsidian.aiTask('Report', 'tc-report')
      const view1 = await obsidian.openView()
      const dup = await obsidian.duplicate(note)
      const orig = rowsFor(note, view1).find((inst) => inst !== dup)!

      await playInstance(orig, view1)
      obsidian.wait(2)
      obsidian.children[0].exit(0)
      await flush()

      obsidian.wait(3)
      const existingTimers = obsidian.timers()
      await obsidian.vault.adapter.write(
        'TaskChute/Log/running-task.json',
        JSON.stringify([
          ...existingTimers,
          {
            date: obsidian.today,
            taskTitle: 'Report',
            taskPath: note,
            startTime: new Date().toISOString(),
            slotKey: dup.slotKey,
            instanceId: dup.instanceId,
            isRoutine: false,
            taskId: 'tc-report',
          },
        ]),
      )

      const view2 = await obsidian.openView()
      await Promise.all([view1.reloadTasksAndRestore(), view2.reloadTasksAndRestore()])

      for (const view of [view1, view2]) {
        const rows = rowsFor(note, view)
        expect(rows.find((inst) => inst.instanceId === orig.instanceId)?.state).toBe('running')
        expect(rows.find((inst) => inst.instanceId === dup.instanceId)?.state).toBe('idle')
      }
      expect(obsidian.timers().map((timer) => timer.instanceId)).toEqual([orig.instanceId])
    })
  })
})
