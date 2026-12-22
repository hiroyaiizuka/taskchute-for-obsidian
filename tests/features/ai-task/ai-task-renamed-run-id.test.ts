import { stopTaskOfRun } from '@/features/goal/sessionTaskEnd'
import { flush } from './aiRunTurnsHarness'
import { Obsidian, TASKS } from './renamedNoteHarness'

const note = (name: string) => `${TASKS}/${name}.md`
const A = note('A')
const B = note('B')

/** The record of an AI keeps the id its note had, also once the row and the timer are gone (LEV-572). */
describe('the AI of a renamed note goes on after its row went back to idle or was deleted', () => {
  let obsidian: Obsidian

  afterEach(() => {
    obsidian.closeViews()
    jest.useRealTimers()
    jest.restoreAllMocks()
  })

  const reload = () => obsidian.views[0].reloadTasksAndRestore()
  const idOf = (path: string) => obsidian.row(path).instanceId
  const timers = () => obsidian.timers().map(({ taskPath, instanceId, startTime }) => ({ taskPath, instanceId, startTime }))
  const minutes = () => obsidian.log().map((entry) => [entry.taskTitle, entry.durationSec / 60]).sort()
  const exit = async (child: number) => {
    obsidian.children[child].say({})
    obsidian.children[child].exit(0)
    await flush()
  }
  /** Closing the chat: the timer of its task first, then the chat itself. */
  const close = async (runId: string) => {
    const { manager } = obsidian
    const views = { getViews: () => obsidian.views, createBackgroundView: async () => null }
    await stopTaskOfRun({ ...obsidian.plugin, taskChuteViews: views }, manager.getRun(runId)!)
    manager.stopRun(runId)
    await flush()
  }

  describe.each(['at work', 'ended'] as const)('renamed with its AI %s', (when) => {
    describe.each(['reset', 'delete'] as const)('%s', (operation) => {
      describe.each(['on its own', 'linked to a human task'] as const)('the new note is %s', (kind) => {
        test.each(['is closed', 'ends'] as const)('its conversation goes on and %s: the new note does not notice', async (end) => {
          obsidian = new Obsidian()
          obsidian.aiTask('A', 'tc-a')
          await obsidian.openView()
          await obsidian.play(A)
          obsidian.wait(10)
          if (when === 'at work') await obsidian.vault.rename(A, B)
          await exit(0)
          if (when === 'ended') await obsidian.vault.rename(A, B)
          await obsidian[operation](B)
          const [talk] = obsidian.manager.getRuns()

          if (kind === 'on its own') obsidian.aiTask('A', 'tc-new')
          else {
            obsidian.humanTask('Write', 'tc-write')
            obsidian.linkedRoutine('A', 'tc-new', 'Write')
          }
          await reload()
          await obsidian.play(A)
          const atWork = kind === 'on its own' ? { A: 'running' } : { A: 'running', Write: 'running' }
          expect(obsidian.states()).toMatchObject(atWork)
          const before = timers()
          expect(before).toHaveLength(Object.keys(atWork).length)

          await obsidian.manager.followUp(talk.id, 'go on')
          await flush()
          expect(obsidian.ais()).toContainEqual(['B', 'running'])
          obsidian.wait(5)
          if (end === 'is closed') await close(talk.id)
          else await exit(2)

          expect(obsidian.states()).toMatchObject(atWork)
          expect(timers()).toEqual(before)
          expect(obsidian.ais()).toContainEqual(['A', 'running'])
          expect(obsidian.children.map((child) => child.killed)).toEqual([[], [], end === 'is closed' ? ['SIGTERM'] : []])
          await reload()
          expect(obsidian.states()).toMatchObject(atWork)
          expect(timers()).toEqual(before)

          await obsidian.stop(A)
          expect(obsidian.timers()).toEqual([])
          expect(minutes()).toEqual(Object.keys(atWork).map((name) => [name, 5]))
        })
      })
    })
  })

  test('a new note of another day, started by a link, does not notice either', async () => {
    obsidian = new Obsidian()
    obsidian.aiTask('A', 'tc-a')
    await obsidian.openView()
    await obsidian.play(A)
    await obsidian.vault.rename(A, B)
    await exit(0)
    await obsidian.reset(B)
    const [talk] = obsidian.manager.getRuns()
    obsidian.aiTask('A', 'tc-new', { target_date: '2026-12-17' })

    await expect(obsidian.views[0].startAiTaskForRequest('tc-new')).resolves.toBe('started')
    await flush()
    const before = timers()
    await obsidian.manager.followUp(talk.id, 'go on')
    await flush()
    await close(talk.id)

    expect(obsidian.states()).toEqual({ A: 'running', B: 'idle' })
    expect(timers()).toEqual(before)
    expect(obsidian.children.map((child) => child.killed)).toEqual([[], [], ['SIGTERM']])
  })

  test('once the record of the AI is gone, the new note keeps its timer and its log', async () => {
    obsidian = new Obsidian()
    obsidian.aiTask('A', 'tc-a')
    await obsidian.openView()
    await obsidian.play(A)
    await obsidian.vault.rename(A, B)
    await exit(0)
    await obsidian.reset(B)
    const [talk] = obsidian.manager.getRuns()
    obsidian.aiTask('A', 'tc-new')
    await reload()
    await obsidian.play(A)
    const id = idOf(A)
    const before = timers()

    obsidian.manager.releaseRun(talk.id)
    expect(obsidian.manager.getRun(talk.id)).toBeUndefined()
    await reload()
    await reload()
    expect(idOf(A)).toBe(id)
    expect(timers()).toEqual(before)
    obsidian.wait(5)
    await exit(1)
    await obsidian.stop(A)
    obsidian.manager.releaseRun(obsidian.manager.getRuns()[0].id)
    expect(obsidian.ais()).toEqual([])
    await reload()

    expect(obsidian.states()).toEqual({ A: 'done', B: 'idle' })
    expect(idOf(A)).toBe(id)
    expect(minutes()).toEqual([['A', 5]])
  })

  describe.each(['headless', 'terminal'] as const)('the runs of the same note leave its ids alone (%s)', (mode) => {
    const rowsOfA = () =>
      obsidian.views[0].taskInstances.filter((inst) => inst.task.path === A)
        .map((inst) => `${inst.state} ${inst.instanceId}`).sort()
    const readAgain = async () => {
      const before = rowsOfA()
      await reload()
      expect(rowsOfA()).toEqual(before)
      await obsidian.reload()
      expect(rowsOfA()).toEqual(before)
    }

    test.each(['never renamed', 'renamed and back'])('reset and run three times a day (%s)', async (name) => {
      obsidian = new Obsidian(mode)
      obsidian.aiTask('A', 'tc-a')
      await obsidian.openView()
      const id = idOf(A)
      for (let time = 0; time < 3; time++) {
        await obsidian.play(A)
        expect(obsidian.timers().map((timer) => timer.instanceId)).toEqual([id])
        obsidian.wait(2)
        await exit(obsidian.children.length - 1)
        if (name === 'renamed and back') {
          await obsidian.vault.rename(A, B)
          await obsidian.vault.rename(B, A)
        }
        if (time < 2) await obsidian.reset(A)
        else await obsidian.stop(A)
        await readAgain()
        expect(rowsOfA()).toEqual([`${time < 2 ? 'idle' : 'done'} ${id}`])
      }
      expect(minutes()).toEqual([['A', 2]])
      expect(obsidian.timers()).toEqual([])
    })

    test('done, run again as another row, and its conversation goes on', async () => {
      obsidian = new Obsidian(mode)
      obsidian.aiTask('A', 'tc-a')
      await obsidian.openView()
      const id = idOf(A)
      for (const minutesOfRun of [2, 3, 4]) {
        if (minutesOfRun > 2) await obsidian.duplicate(A)
        const idle = obsidian.views[0].taskInstances.find((inst) => inst.state === 'idle')
        await obsidian.views[0].startInstance(idle!)
        await flush()
        obsidian.wait(minutesOfRun)
        await exit(obsidian.children.length - 1)
        const running = obsidian.views[0].taskInstances.find((inst) => inst.state === 'running')
        await obsidian.views[0].stopInstance(running!)
        await flush()
        await readAgain()
      }
      expect(rowsOfA()).toContain(`done ${id}`)
      expect(minutes()).toEqual([['A', 2], ['A', 3], ['A', 4]])

      if (mode === 'headless') {
        await obsidian.manager.followUp(obsidian.manager.getRuns()[0].id, 'go on')
        await flush()
        const before = rowsOfA()
        await reload()
        expect(rowsOfA()).toEqual(before)
      }
    })
  })

  test('a manager kept from before the update says nothing of the ids, and the list is read as before', async () => {
    obsidian = new Obsidian()
    obsidian.keepOlderManager()
    obsidian.aiTask('A', 'tc-a')
    const said = jest.spyOn(console, 'error')
    await obsidian.openView()
    const id = idOf(A)
    await obsidian.play(A)
    await reload()
    expect(obsidian.states()).toEqual({ A: 'running' })
    await obsidian.stop(A)
    await reload()
    expect(obsidian.states()).toEqual({ A: 'done' })
    expect(idOf(A)).toBe(id)
    expect(said).not.toHaveBeenCalled()
  })

  test('without an AI manager the list is read as before', async () => {
    obsidian = new Obsidian()
    obsidian.plugin.aiTaskManager = undefined
    obsidian.humanTask('A', 'tc-a')
    await obsidian.openView()
    await obsidian.play(A)
    await obsidian.vault.rename(A, B)
    obsidian.humanTask('A', 'tc-new')
    await reload()
    expect(obsidian.states()).toEqual({ A: 'idle', B: 'running' })
    expect(idOf(A)).not.toBe(idOf(B))
  })
})
