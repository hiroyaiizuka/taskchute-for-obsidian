import { flush } from './aiRunTurnsHarness'
import { Obsidian, TASKS, type FolderNews } from './renamedNoteHarness'

const RENAMED = `${TASKS}/Renamed.md`
const FOLDER = `${TASKS}/Week`

describe('around a note renamed while its AI runs (LEV-572)', () => {
  let obsidian: Obsidian
  let note: string

  const begin = async (mode?: 'headless' | 'terminal', more: Record<string, unknown> = {}) => {
    obsidian = new Obsidian(mode)
    note = obsidian.aiTask('Report', 'tc-report', more)
    await obsidian.openView()
    await obsidian.play(note)
    obsidian.wait(10)
  }

  afterEach(() => {
    obsidian.closeViews()
    jest.useRealTimers()
    jest.restoreAllMocks()
  })

  test.each([false, true])('whoever hears of it first (views first: %s)', async (viewsFirst) => {
    await begin()
    obsidian.vault.lastListenerFirst = viewsFirst
    await obsidian.openView()
    await obsidian.vault.rename(note, RENAMED)

    expect(obsidian.views.map((view) => obsidian.states(view))).toEqual([{ Renamed: 'running' }, { Renamed: 'running' }])
    expect(obsidian.ais()).toEqual([['Renamed', 'running']])
    expect(obsidian.timers()).toHaveLength(1)
    expect(obsidian.children[0].killed).toEqual([])
  })

  test('with no view open', async () => {
    await begin()
    const [{ since }] = obsidian.rows()
    obsidian.closeViews()
    await obsidian.vault.rename(note, RENAMED)
    await obsidian.openView()

    expect(obsidian.rows()).toEqual([{ path: RENAMED, state: 'running', since }])
    await obsidian.stop(RENAMED)
    expect(obsidian.children[0].killed).toEqual(['SIGTERM'])
    expect(obsidian.states()).toEqual({ Renamed: 'done' })
  })

  test('with no view open, its folder renamed', async () => {
    obsidian = new Obsidian()
    note = obsidian.aiTask('Week/Report', 'tc-report')
    await obsidian.openView()
    await obsidian.play(note)
    obsidian.closeViews()
    await obsidian.vault.renameFolder(FOLDER, `${TASKS}/Old week`, 'folder')

    expect(obsidian.ais()).toEqual([['Old week/Report', 'running']])
  })

  test('with a view on another day', async () => {
    await begin()
    obsidian.closeViews()
    await obsidian.openView(new Date(2026, 11, 20))
    await obsidian.vault.rename(note, RENAMED)
    const today = await obsidian.openView()

    expect(obsidian.states(today)).toEqual({ Renamed: 'running' })
    expect(obsidian.children[0].killed).toEqual([])
  })

  describe.each(['an AI task', 'a human task'])('%s, renamed later in the day or after it', (kind) => {
    beforeEach(async () => {
      obsidian = new Obsidian()
      note = kind === 'an AI task' ? obsidian.aiTask('Report', 'tc-report') : obsidian.humanTask('Report', 'tc-report')
      obsidian.humanTask('Other', 'tc-other')
      obsidian.plugin.settings.slotKeys = { 'tc-other': '8:00-12:00' }
      await obsidian.openView()
      await obsidian.play(note)
    })

    test('the timer keeps its part of the day, a task not done yet moves on to this one', async () => {
      const slots = () => obsidian.views[0].taskInstances.map((inst) => `${inst.task.name} ${inst.slotKey}`).sort()
      expect(slots()).toEqual(['Other 8:00-12:00', 'Report 8:00-12:00'])
      obsidian.wait(4 * 60)
      await obsidian.vault.rename(note, RENAMED)

      expect(slots()).toEqual(['Other 12:00-16:00', 'Renamed 8:00-12:00'])
      expect(obsidian.states()).toEqual({ Other: 'idle', Renamed: 'running' })
    })

    test('the timer stays on the day it was started', async () => {
      const startedOn = obsidian.today
      obsidian.wait(16 * 60)
      await obsidian.vault.rename(note, RENAMED)
      expect(obsidian.today).not.toBe(startedOn)
      expect(obsidian.states()).toEqual({ Other: 'idle', Renamed: 'running' })
      expect(obsidian.timers().map(({ date, taskPath }) => ({ date, taskPath }))).toEqual([{ date: startedOn, taskPath: RENAMED }])

      await obsidian.stop(RENAMED)
      expect(obsidian.log(startedOn)).toEqual([{ taskPath: RENAMED, taskTitle: 'Renamed', durationSec: 16 * 3600 }])
      expect(obsidian.log()).toEqual([])
    })
  })

  describe.each<FolderNews>(['folder, notes', 'notes, folder', 'folder', 'notes'])('its folder is renamed, told by: %s', (news) => {
    test.each([false, true])('(views first: %s)', async (viewsFirst) => {
      obsidian = new Obsidian()
      obsidian.vault.lastListenerFirst = viewsFirst
      note = obsidian.aiTask('Week/Report', 'tc-report')
      const other = obsidian.aiTask('Weekly', 'tc-weekly')
      await obsidian.openView()
      await obsidian.play(note)
      await obsidian.play(other)
      obsidian.wait(10)
      await obsidian.vault.renameFolder(FOLDER, `${TASKS}/Old week`, news)

      expect(obsidian.states()).toEqual({ 'Old week/Report': 'running', Weekly: 'running' })
      expect(obsidian.ais()).toEqual([['Old week/Report', 'running'], ['Weekly', 'running']])
      expect(obsidian.timers().map((timer) => timer.taskPath).sort()).toEqual([`${TASKS}/Old week/Report.md`, other])

      await obsidian.stop(`${TASKS}/Old week/Report.md`)
      expect(obsidian.children.map((child) => child.killed)).toEqual([['SIGTERM'], []])
      expect(obsidian.log()).toEqual([
        { taskPath: `${TASKS}/Old week/Report.md`, taskTitle: 'Report', durationSec: 600 },
      ])
    })
  })

  test('a note named like the folder stays where it is', async () => {
    obsidian = new Obsidian()
    const alike = obsidian.aiTask('Week', 'tc-week')
    obsidian.aiTask('Old week', 'tc-old-week')
    obsidian.aiTask('Week/Report', 'tc-report')
    await obsidian.openView()
    await obsidian.play(alike)
    await obsidian.vault.renameFolder(FOLDER, `${TASKS}/Old week`, 'folder, notes')

    expect(obsidian.states()).toEqual({ Week: 'running', 'Old week': 'idle', 'Old week/Report': 'idle' })
    expect(obsidian.timers().map((timer) => timer.taskPath)).toEqual([alike])
  })

  test('a linked pair goes along with its folder', async () => {
    obsidian = new Obsidian()
    const human = obsidian.humanTask('Week/Write', 'tc-write')
    obsidian.linkedRoutine('Week/Review', 'tc-review', 'Write')
    await obsidian.openView()
    await obsidian.play(human)
    await obsidian.vault.renameFolder(FOLDER, `${TASKS}/Old week`, 'folder, notes')
    expect(obsidian.states()).toEqual({ 'Old week/Write': 'running', 'Old week/Review': 'running' })

    obsidian.children[0].exit(0)
    await flush()
    expect(obsidian.states()).toEqual({ 'Old week/Write': 'done', 'Old week/Review': 'done' })
  })

  describe('a new note takes the old name', () => {
    const takeOldName = async (kind: 'ai' | 'human') => {
      if (kind === 'ai') obsidian.aiTask('Report', 'tc-new')
      else obsidian.humanTask('Report', 'tc-new')
      await obsidian.views[0].reloadTasksAndRestore()
    }

    describe.each(['headless', 'terminal'] as const)('%s', (mode) => {
      beforeEach(async () => {
        await begin(mode)
        await obsidian.vault.rename(note, RENAMED)
        await takeOldName('ai')
        obsidian.wait(5)
      })

      test('it is an idle row of its own', () => {
        expect(obsidian.rows()).toEqual([
          { path: RENAMED, state: 'running', since: expect.any(Number) as number },
          { path: note, state: 'idle' },
        ])
        const ids = obsidian.views[0].taskInstances.map((inst) => inst.instanceId)
        expect(new Set(ids).size).toBe(2)
      })

      test('▶ and ■ on it start and stop its own AI only', async () => {
        await obsidian.play(note)
        expect(obsidian.states()).toEqual({ Renamed: 'running', Report: 'running' })
        expect(obsidian.children).toHaveLength(2)

        obsidian.wait(2)
        await obsidian.stop(note)
        await obsidian.views[0].reloadTasksAndRestore()

        expect(obsidian.states()).toEqual({ Renamed: 'running', Report: 'done' })
        expect(obsidian.children.map((child) => child.killed)).toEqual([[], ['SIGTERM']])
        expect(obsidian.log()).toEqual([{ taskPath: note, taskTitle: 'Report', durationSec: 120 }])
      })

      test('■ on the renamed one stops only its own AI, and both are logged', async () => {
        await obsidian.play(note)
        obsidian.wait(2)
        await obsidian.stop(RENAMED)
        expect(obsidian.states()).toEqual({ Renamed: 'done', Report: 'running' })
        expect(obsidian.children.map((child) => child.killed)).toEqual([['SIGTERM'], []])

        await obsidian.stop(note)
        await obsidian.views[0].reloadTasksAndRestore()
        expect(obsidian.states()).toEqual({ Renamed: 'done', Report: 'done' })
        expect(obsidian.log()).toEqual([
          { taskPath: RENAMED, taskTitle: 'Renamed', durationSec: 1020 },
          { taskPath: note, taskTitle: 'Report', durationSec: 120 },
        ])
      })

      test('deleting it, or putting it back to idle, leaves the renamed one alone', async () => {
        await obsidian.play(note)
        await obsidian.reset(note)
        expect(obsidian.states()).toEqual({ Renamed: 'running', Report: 'idle' })
        await obsidian.delete(note)
        await obsidian.views[0].reloadTasksAndRestore()

        expect(obsidian.states()).toEqual({ Renamed: 'running' })
        expect(obsidian.timers().map((timer) => timer.taskPath)).toEqual([RENAMED])
        expect(obsidian.children.map((child) => child.killed)).toEqual([[], ['SIGTERM']])
      })
    })

    test('it does not get the timer while Obsidian has not read the renamed note', async () => {
      await begin()
      await obsidian.vault.rename(note, RENAMED)
      obsidian.vault.unread.add(RENAMED)
      await takeOldName('ai')

      expect(obsidian.states()).toEqual({ Renamed: 'running', Report: 'idle' })
    })

    test('the timers and the AIs keep to their notes when Obsidian reloads', async () => {
      await begin('terminal')
      await obsidian.vault.rename(note, RENAMED)
      await takeOldName('ai')
      await obsidian.play(note)
      const rows = obsidian.rows()
      await obsidian.reload()

      expect(obsidian.rows()).toEqual(rows)
      await obsidian.stop(RENAMED)
      expect(obsidian.children.map((child) => child.killed)).toEqual([['SIGTERM'], []])
    })

    test('when the AI of the renamed one is cut off, the timer of the new one goes on', async () => {
      await begin()
      await obsidian.vault.rename(note, RENAMED)
      await takeOldName('human')
      await obsidian.play(note)
      await obsidian.reload()

      expect(obsidian.states()).toEqual({ Renamed: 'idle', Report: 'running' })
      expect(obsidian.timers().map((timer) => timer.taskPath)).toEqual([note])
    })

    test('a human task renamed while it is timed keeps its timer too', async () => {
      obsidian = new Obsidian()
      note = obsidian.humanTask('Report', 'tc-report')
      await obsidian.openView()
      await obsidian.play(note)
      obsidian.wait(10)
      await obsidian.vault.rename(note, RENAMED)
      await takeOldName('human')
      expect(obsidian.states()).toEqual({ Renamed: 'running', Report: 'idle' })

      await obsidian.stop(RENAMED)
      expect(obsidian.states()).toEqual({ Renamed: 'done', Report: 'idle' })
      expect(obsidian.log()).toEqual([{ taskPath: RENAMED, taskTitle: 'Renamed', durationSec: 600 }])
    })
  })

  describe('a copy of the note', () => {
    test('operations on the renamed one leave the copy alone, and the other way round', async () => {
      await begin()
      const copy = obsidian.aiTask('Report copy', 'tc-report')
      await obsidian.vault.rename(note, RENAMED)
      await obsidian.vault.rename(copy, `${TASKS}/Copy.md`)
      expect(obsidian.states()).toEqual({ Copy: 'idle', Renamed: 'running' })
      await obsidian.delete(`${TASKS}/Copy.md`)

      expect(obsidian.states()).toEqual({ Renamed: 'running' })
      expect(obsidian.children[0].killed).toEqual([])
    })
  })

  describe('renamed outside Obsidian', () => {
    test('the timer goes on while the AI is at work, and ■ stops both', async () => {
      await begin()
      const [{ since }] = obsidian.rows()
      obsidian.vault.renameOutside(note, RENAMED)
      await obsidian.views[0].reloadTasksAndRestore()
      expect(obsidian.rows()).toEqual([{ path: RENAMED, state: 'running', since }])

      await obsidian.stop(RENAMED)
      expect(obsidian.children[0].killed).toEqual(['SIGTERM'])
      expect(obsidian.states()).toEqual({ Renamed: 'done' })
    })

    test('an AI that was cut off does not hold it', async () => {
      await begin()
      obsidian.vault.renameOutside(note, RENAMED)
      await obsidian.reload()

      expect(obsidian.states()).toEqual({ Renamed: 'idle' })
    })

    test('nor does it hold the timer of another note', async () => {
      await begin()
      const other = obsidian.aiTask('Other', 'tc-other')
      obsidian.closeViews()
      obsidian.vault.renameOutside(note, RENAMED)
      const [timer] = obsidian.timers()
      await obsidian.vault.adapter.write('TaskChute/Log/running-task.json', JSON.stringify([
        timer, { ...timer, taskPath: other, taskTitle: 'Other', taskId: 'tc-other', instanceId: 'other-timer' },
      ]))
      await obsidian.openView()

      expect(obsidian.states()).toEqual({ Other: 'idle', Renamed: 'running' })
    })
  })

  describe('whose timer it is', () => {
    const asks = (path: string, timerStartedAt = Date.now()) =>
      obsidian.manager.hasTaskRunLifecycle(path, { instanceId: obsidian.manager.getRuns()[0].instanceId, timerStartedAt })

    test('an AI at work is another note\'s only once its own note is gone', async () => {
      await begin()
      expect(asks(RENAMED)).toBe(false)
      obsidian.vault.renameOutside(note, RENAMED)
      expect(asks(RENAMED)).toBe(true)
    })

    test('an AI that has ended answers for its own timer, not for a later one or another one', async () => {
      await begin()
      const startedAt = obsidian.rows()[0].since
      obsidian.children[0].exit(0)
      await flush()
      await obsidian.vault.rename(note, RENAMED)
      obsidian.wait(1)

      expect(asks(RENAMED, startedAt)).toBe(true)
      expect(asks(RENAMED)).toBe(false)
      expect(obsidian.manager.hasTaskRunLifecycle(RENAMED, { instanceId: 'another', timerStartedAt: startedAt })).toBe(false)
    })
  })

  describe('renamed while the AI manager is still getting the AI ready', () => {
    const file = (path: string) => obsidian.vault.note(path, obsidian.vault.frontmatter(path))
    const start = (path: string) => obsidian.manager.startRun(file(path), { mode: 'headless' })

    beforeEach(() => {
      obsidian = new Obsidian()
      note = obsidian.aiTask('Report', 'tc-report')
    })

    test.each(['before', 'after'] as const)('a stop asked for %s the rename reaches it, and nothing stays behind', async (when) => {
      const starting = start(note)
      if (when === 'before') expect(obsidian.manager.requestStopForTask(note)).toBe(true)
      const renaming = obsidian.vault.rename(note, RENAMED)
      if (when === 'after') expect(obsidian.manager.requestStopForTask(RENAMED)).toBe(true)
      await starting
      await renaming
      expect(obsidian.ais()).toEqual([['Renamed', 'stopping']])
      obsidian.children[0].exit(null, 'SIGTERM')

      await start(RENAMED)
      obsidian.aiTask('Report', 'tc-new')
      await start(note)
      expect(obsidian.ais().slice(1)).toEqual([['Renamed', 'running'], ['Report', 'running']])
    })

    test('the same for a follow-up', async () => {
      const run = await start(note)
      obsidian.children[0].say({})
      obsidian.children[0].exit(0)
      await flush()
      const following = obsidian.manager.followUp(run.id, 'go on')
      obsidian.manager.requestStopForTask(note)
      const renaming = obsidian.vault.rename(note, RENAMED)
      await following
      await renaming
      expect(obsidian.children[1].killed).toEqual(['SIGTERM'])
      obsidian.children[1].exit(null, 'SIGTERM')
      await flush()

      await obsidian.manager.followUp(run.id, 'once more')
      expect(obsidian.children[2].killed).toEqual([])
      expect(obsidian.ais()).toEqual([['Renamed', 'running']])
    })
  })

  describe('an AI that is really gone', () => {
    const renames: Array<[string, () => Promise<string>]> = [
      ['not renamed', async () => note],
      ['renamed', async () => {
        await obsidian.vault.rename(note, RENAMED)
        return RENAMED
      }],
      ['renamed and back', async () => {
        await obsidian.vault.rename(note, RENAMED)
        await obsidian.vault.rename(RENAMED, note)
        return note
      }],
    ]

    test.each(renames)('cut off by a reload: the timer is cleared (%s)', async (_name, rename) => {
      await begin()
      const path = await rename()
      await obsidian.reload()

      expect(obsidian.rows()).toEqual([{ path, state: 'idle' }])
      expect(obsidian.log()).toEqual([])
      await obsidian.views[0].reloadTasksAndRestore()
      expect(obsidian.timers()).toEqual([])
      await obsidian.play(path)
      expect(obsidian.states()).toEqual({ [path.slice(TASKS.length + 1, -3)]: 'running' })
    })

    test.each(renames)('the record of the AI is lost: the timer is cleared (%s)', async (_name, rename) => {
      await begin('terminal')
      const path = await rename()
      await obsidian.reload({ loseAiRuns: true })

      expect(obsidian.rows()).toEqual([{ path, state: 'idle' }])
      expect(obsidian.timers()).toEqual([])
    })

    test('cut off, then renamed before a view opens: the timer is cleared', async () => {
      await begin()
      await obsidian.reload({ view: false })
      await obsidian.vault.rename(note, RENAMED)
      await obsidian.openView()

      expect(obsidian.rows()).toEqual([{ path: RENAMED, state: 'idle' }])
    })
  })

  describe('after Obsidian reloads', () => {
    test('also when it went down right after the rename', async () => {
      await begin('terminal')
      await obsidian.vault.rename(note, RENAMED)
      await obsidian.reload({ crash: true })

      expect(obsidian.states()).toEqual({ Renamed: 'running' })
      expect(obsidian.ais()).toEqual([['Renamed', 'running']])
    })

    test('a terminal AI renamed before it goes on with its timer', async () => {
      await begin('terminal')
      await obsidian.vault.rename(note, RENAMED)
      const rows = obsidian.rows()
      await obsidian.reload()
      expect(obsidian.rows()).toEqual(rows)
      expect(obsidian.ais()).toEqual([['Renamed', 'running']])

      await obsidian.vault.rename(RENAMED, `${TASKS}/Again.md`)
      expect(obsidian.states()).toEqual({ Again: 'running' })
      await obsidian.stop(`${TASKS}/Again.md`)
      expect(obsidian.children[0].killed).toEqual(['SIGTERM'])
    })

    test.each(['headless', 'terminal'] as const)('the timer of an AI that had ended goes on (%s)', async (mode) => {
      await begin(mode)
      obsidian.children[0].exit(0)
      await flush()
      await obsidian.vault.rename(note, RENAMED)
      await obsidian.reload()

      expect(obsidian.states()).toEqual({ Renamed: 'running' })
    })
  })

  test('a follow-up after the rename is of the new name, and the earlier note stays as it was', async () => {
    await begin()
    obsidian.children[0].say({ text: 'first answer' })
    obsidian.children[0].exit(0)
    await flush()
    const before = obsidian.aiLogs()
    const [run] = obsidian.manager.getRuns()
    await obsidian.vault.rename(note, RENAMED)
    expect(run.taskPath).toBe(note)
    expect(obsidian.aiLogs()).toEqual(before)

    await obsidian.manager.followUp(run.id, 'go on')
    await obsidian.views[0].reloadTasksAndRestore()
    expect(obsidian.states()).toEqual({ Renamed: 'running' })
    expect(obsidian.ais()).toEqual([['Renamed', 'running']])
    obsidian.children[1].say({ text: 'second answer' })
    obsidian.children[1].exit(0)
    await flush()

    const after = obsidian.aiLogs()
    const [first] = Object.keys(before)
    expect(after[first]).toBe(before[first])
    const added = Object.keys(after).filter((path) => path !== first)
    expect(added).toHaveLength(1)
    expect(after[added[0]]).toContain(`task_path: "${RENAMED}"`)
    expect(before[first]).toContain(`task_path: "${note}"`)
  })

  test('follow-ups and renames in turn', async () => {
    await begin()
    const { manager } = obsidian
    const [run] = manager.getRuns()
    const names = [RENAMED, `${TASKS}/Second.md`, `${TASKS}/Third.md`]
    const finish = async (child: number) => {
      obsidian.children[child].say({})
      obsidian.children[child].exit(0)
      await flush()
    }
    await finish(0)
    await obsidian.vault.rename(note, names[0])
    await manager.followUp(run.id, 'go on')
    await obsidian.vault.rename(names[0], names[1])
    expect(run.taskPath).toBe(names[1])
    await finish(1)
    await obsidian.vault.rename(names[1], names[2])
    await manager.followUp(run.id, 'go on')
    expect(run.taskPath).toBe(names[2])
  })

  test('a follow-up after it ended and was renamed twice is of the last name', async () => {
    await begin()
    const { manager } = obsidian
    const [run] = manager.getRuns()
    obsidian.children[0].say({})
    obsidian.children[0].exit(0)
    await flush()
    const last = `${TASKS}/Second.md`
    await obsidian.vault.rename(note, RENAMED)
    await obsidian.vault.rename(RENAMED, last)

    await manager.followUp(run.id, 'go on')
    await flush()

    expect(obsidian.ais()).toEqual([['Second', 'running']])
    expect(obsidian.rows().map((row) => row.path)).toEqual([last])
    await obsidian.stop(last)
    expect(obsidian.children[1].killed).toEqual(['SIGTERM'])
  })

  test('a follow-up while the timer of the cut-off turn is cleared leaves the old name free', async () => {
    await begin()
    obsidian.children[0].say({})
    await obsidian.reload({ view: false })
    const { manager } = obsidian
    const [run] = manager.getRuns()
    let letGo: () => void = () => undefined
    const clearing = manager.coordinateInterruptedTaskStateReconciliation(
      run.id, { instanceId: run.instanceId }, () => new Promise<void>((resolve) => (letGo = resolve)),
    )
    await obsidian.vault.rename(note, RENAMED)
    await manager.followUp(run.id, 'go on')
    letGo()
    await clearing
    obsidian.aiTask('Report', 'tc-new')

    await manager.startRun(obsidian.vault.note(note, obsidian.vault.frontmatter(note)), { mode: 'headless' })
    expect(obsidian.ais()).toEqual([['Renamed', 'running'], ['Report', 'running']])
  })

  test('a manager kept from before the update behaves as it did', async () => {
    await begin()
    obsidian.keepOlderManager()
    await obsidian.vault.rename(note, RENAMED)

    expect(obsidian.states()).toEqual({ Renamed: 'idle' })
    expect(obsidian.timers()).toEqual([])
    expect(obsidian.children[0].killed).toEqual([])
  })

  test('a manager kept from before the update, with a linked pair', async () => {
    obsidian = new Obsidian()
    const human = obsidian.humanTask('Write', 'tc-write')
    obsidian.linkedRoutine('Review', 'tc-review', 'Write')
    await obsidian.openView()
    await obsidian.play(human)
    obsidian.keepOlderManager()
    await obsidian.vault.rename(human, RENAMED)

    expect(obsidian.states()).toEqual({ Renamed: 'running', Review: 'running' })
    await obsidian.stop(RENAMED)
    expect(obsidian.states()).toEqual({ Renamed: 'done', Review: 'done' })
  })

  test('a manager that is gone no longer listens', async () => {
    await begin()
    const views = obsidian.views.length
    obsidian.manager.dispose()
    expect(obsidian.vault.listening).toBe(views)
  })
})
