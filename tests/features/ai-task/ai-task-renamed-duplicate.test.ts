import type { TaskInstance } from '@/types'
import { flush } from './aiRunTurnsHarness'
import { Obsidian, TASKS } from './renamedNoteHarness'

const note = (name: string) => `${TASKS}/${name}.md`
const A = note('A')
const B = note('B')
const TIMERS = 'TaskChute/Log/running-task.json'
const daily = {
  isRoutine: true, routine_type: 'daily', routine_interval: 1, routine_enabled: true, routine_start: '2026-12-16',
}

interface Rows {
  resetTaskToIdle(inst: TaskInstance): Promise<void>
  deleteTask(inst: TaskInstance): Promise<void>
  taskScheduleController: { moveTaskToDate(inst: TaskInstance, date: string): Promise<boolean> }
}

describe('the id of a row is kept (LEV-572)', () => {
  let obsidian: Obsidian

  afterEach(() => {
    obsidian.closeViews()
    jest.useRealTimers()
    jest.restoreAllMocks()
  })

  const view = () => obsidian.views[0]
  const rowsOf = () => view() as unknown as Rows
  const reload = () => view().reloadTasksAndRestore()
  /** The row made with this id, even when something was added to it since. */
  const find = (id: string) => {
    const found = view().taskInstances.find((inst) => inst.instanceId.startsWith(id))
    if (!found) throw new Error(`No row ${id}: ${JSON.stringify(rows())}`)
    return found
  }
  const rows = () => view().taskInstances.map((inst) => [inst.instanceId, inst.state]).sort()
  const play = async (id: string) => {
    await view().startInstance(find(id))
    await flush()
  }
  const remove = async (id: string) => {
    await rowsOf().deleteTask(find(id))
    await flush()
    await reload()
  }
  const endAi = async () => {
    const child = obsidian.children[obsidian.children.length - 1]
    child.say({})
    child.exit(0)
    await flush()
  }
  const logged = () => obsidian.log().map(({ taskTitle, durationSec }) => `${taskTitle} ${durationSec / 60}m`)

  /** The day's state knows a duplicate by the id of its row. */
  describe.each([
    ['headless', 'set back to idle, then renamed'],
    ['headless', 'renamed, then set back to idle'],
    ['terminal', 'set back to idle, then renamed'],
    ['terminal', 'renamed, then set back to idle'],
  ] as const)('a duplicate whose AI ended, %s: %s, the window reloaded', (mode, order) => {
    const endAndRename = async (id: string) => {
      await endAi()
      const steps = [() => rowsOf().resetTaskToIdle(find(id)), () => obsidian.vault.rename(A, B)]
      if (order.startsWith('renamed')) steps.reverse()
      for (const step of steps) {
        await step()
        await flush()
      }
      await reload()
      await obsidian.reload()
      await reload()
      expect(find(id)).toMatchObject({ state: 'idle', task: { path: B } })
    }
    const begin = async (more: Record<string, unknown> = {}) => {
      obsidian = new Obsidian(mode)
      obsidian.aiTask('A', 'tc-a', more)
      await obsidian.openView()
      const { instanceId: id } = await obsidian.duplicate(A)
      const { instanceId: other } = await obsidian.duplicate(A)
      await play(id)
      obsidian.wait(3)
      await endAndRename(id)
      return { id, other }
    }

    test('the only row of the day, deleted: the note stays', async () => {
      obsidian = new Obsidian(mode)
      obsidian.aiTask('A', 'tc-a')
      await obsidian.openView()
      await rowsOf().taskScheduleController.moveTaskToDate(await obsidian.duplicate(A), '2026-12-17')
      await flush()
      await reload()
      await obsidian.play(A)
      await obsidian.stop(A)
      await endAi()
      obsidian.wait(24 * 60)
      await obsidian.reload()
      expect(rows()).toHaveLength(1)
      const [[id]] = rows()
      await play(id)
      await endAndRename(id)

      await remove(id)

      expect(obsidian.vault.files.has(B)).toBe(true)
      expect(rows()).toEqual([])
    })

    test.each([['a task', {}], ['a routine', daily]])('%s, deleted: the note and its other rows stay', async (_kind, more) => {
      const { id, other } = await begin(more)

      await remove(id)

      const left = [[`${B}_2026-12-16_base`, 'idle'], [other, 'idle']].sort()
      expect(obsidian.vault.files.has(B)).toBe(true)
      expect(rows()).toEqual(left)
      await obsidian.reload()
      expect(rows()).toEqual(left)
    })

    test('▶ and ■: it is done, and the other rows stay', async () => {
      const { id, other } = await begin()

      await play(id)
      await reload()
      expect(find(id).state).toBe('running')
      obsidian.wait(4)
      await view().stopInstance(find(id))
      await flush()
      await reload()

      expect(rows()).toEqual([[`${B}_2026-12-16_base`, 'idle'], [id, 'done'], [other, 'idle']].sort())
      expect(logged()).toEqual(['B 4m'])
    })
  })

  /** The file of the timers is being written, or cannot be read, at one of two reads. */
  describe.each(['humanTask', 'aiTask'] as const)('%s, not renamed, the timers are read twice', (kind) => {
    test.each<[string, (now: string) => string[]]>([
      ['the first read is from before the start', (now) => ['[]', now]],
      ['the first read is broken', (now) => [now.slice(0, 20), now]],
      ['the second read is broken', (now) => [now, now.slice(0, 20)]],
      ['the second read is from after the end', (now) => [now, '[]']],
    ])('%s: the row keeps its timer', async (_what, reads) => {
      jest.spyOn(console, 'warn').mockImplementation(() => undefined)
      obsidian = new Obsidian()
      obsidian[kind]('A', 'tc-a')
      await obsidian.openView()
      await obsidian.play(A)
      const id = obsidian.row(A).instanceId
      obsidian.wait(10)
      const { adapter } = obsidian.vault
      const { read } = adapter
      const odd = reads(await read(TIMERS))
      adapter.read = async (path) => (path === TIMERS ? odd.shift() : undefined) ?? read(path)

      await reload()

      expect(odd.length).toBeLessThan(2)
      odd.length = 0
      expect(obsidian.row(A).instanceId).toBe(id)
      if (obsidian.row(A).state === 'idle') await obsidian.play(A)
      if (kind === 'aiTask') await endAi()
      obsidian.wait(5)
      await reload()
      expect(rows()).toEqual([[id, 'running']])
      await obsidian.stop(A)
      await reload()
      expect(rows()).toEqual([[id, 'done']])
      expect(obsidian.timers()).toEqual([])
      expect(logged()).toHaveLength(1)
    })
  })
})
