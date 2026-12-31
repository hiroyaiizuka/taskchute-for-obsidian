/**
 * A renamed note takes its past runs and the rest of its day along when it is
 * renamed again at once, when another note had its name before, and when the
 * log folder was not chosen yet (review of #554).
 *
 * Real: the view and the path, day state, store and log services. Fake: the
 * vault, whose files take time.
 */
import { TFolder, type Plugin, type TFile } from 'obsidian'
import type { TaskChuteView } from '@/features/core/views/TaskChuteView'
import { watchNoteIds } from '@/services/observedRename'
import { PathService } from '@/services/PathService'
import type { DayState, TaskChutePluginLike, TaskInstance } from '@/types'
import { closeView, createPlugin, NoteVault, openView, row, TASKS } from './noteEventsHarness'

const TODAY = '2026-12-16'
const A = `${TASKS}/A.md`
const B = `${TASKS}/B.md`
const C = `${TASKS}/C.md`
const RECIPE = 'Recipes/Steps.md'
const OTHER_RECIPE = 'Recipes/Other.md'
const LOG = 'TaskChute/Logs'
const OTHER_LOG = 'TaskChute/Log'
const NOON = '12:00-16:00'
const EVENING = '16:00-0:00'

type Inner = {
  duplicateInstance(instance: TaskInstance): Promise<unknown>
  deleteInstance(instance: TaskInstance): Promise<unknown>
  taskMutationService: { persistSlotAssignment(instance: TaskInstance): unknown }
}

describe('A renamed note', () => {
  let vault: NoteVault
  let view: TaskChuteView
  let plugin: TaskChutePluginLike
  let paths: PathService

  const pass = (ms: number) => jest.advanceTimersByTimeAsync(ms)
  const done = async (work: Promise<unknown>, ms = 1_000) => {
    await pass(ms)
    await work
  }
  const read = <T>(name: string) => JSON.parse(vault.files.get(`${LOG}/${name}`)!.text) as T
  const day = () => read<{ days: Record<string, DayState> }>('2026-12-state.json').days[TODAY]
  const kept = () => ({
    hidden: day().hiddenRoutines.map((entry) => typeof entry === 'string' ? entry : entry.path),
    copies: day().duplicatedInstances.map((entry) => entry.originalPath),
    removed: day().deletedInstances.map((entry) => entry.path),
    recipes: Object.keys(day().recipeProgress ?? {}).map((key) => key.split('::')[0]),
  })
  const seedDay = (state: Record<string, unknown>) => vault.write(`${LOG}/2026-12-state.json`, JSON.stringify({ days: { [TODAY]: state }, metadata: { version: '1.0', lastUpdated: '' } }))
  /** Six months of runs of the note at A. */
  function seedRuns(id?: string) {
    for (let month = 7; month <= 12; month++) {
      const key = `2026-${String(month).padStart(2, '0')}`
      const run = (date: number) => [{
        taskTitle: 'A', taskPath: A, ...(id ? { taskId: id } : {}), instanceId: `${month}-${date}`, slotKey: 'none',
        startTime: '10:00:00', stopTime: '10:10:00', durationSec: 600, isCompleted: true,
      }]
      vault.write(`${LOG}/${key}-tasks.json`, JSON.stringify({ taskExecutions: { [`${key}-01`]: run(1), [`${key}-02`]: run(2) }, dailySummary: {} }))
    }
  }
  const runs = () => Array.from({ length: 6 }, (_, k) => read<{ taskExecutions: Record<string, Array<{ taskPath: string }>> }>(`2026-${String(k + 7).padStart(2, '0')}-tasks.json`))
    .flatMap(({ taskExecutions }) => Object.values(taskExecutions).flat().map(({ taskPath }) => taskPath))
  const note = (path: string, id?: string) => vault.note(path, { tags: ['task'], target_date: TODAY, ...(id ? { taskId: id } : {}) })

  async function open(folderNames?: TaskChutePluginLike['settings']['folderNames']) {
    plugin = createPlugin(vault)
    watchNoteIds(Object.assign(plugin, { registerEvent: () => undefined }) as unknown as Plugin)
    if (folderNames) plugin.settings.folderNames = folderNames
    paths = new PathService(plugin as never)
    plugin.pathManager = paths
    const opening = openView(vault, plugin)
    await pass(3_000)
    view = await opening
  }
  async function moveToSlot(path: string) {
    const inst = row(view, path)
    inst.slotKey = EVENING
    void (view as unknown as Inner).taskMutationService.persistSlotAssignment(inst)
    await pass(1_000)
  }
  function setOrder(path: string, order: number, slot = 'none') {
    const state = view.getCurrentDayState()
    state.orders = { ...state.orders, [`${path}::${slot}`]: order }
    state.ordersMeta = { ...state.ordersMeta, [`${path}::${slot}`]: { order, updatedAt: Date.now() } }
  }
  const copy = (path: string) => done((view as unknown as Inner).duplicateInstance(row(view, path)))
  /** Makes two copies of the row, removes one, checks a recipe step and hides the row itself for today. */
  async function changeDay(path: string, id?: string) {
    await copy(path)
    await copy(path)
    const last = view.taskInstances.filter((inst) => inst.task.path === path && inst.isDuplicate).pop()!
    await done((view as unknown as Inner).deleteInstance(last))
    view.dayStateManager.setRecipeProgress(`task:${id ?? path}::${RECIPE}`, { recipePath: RECIPE, checkedStepIds: ['1'], updatedAt: Date.now() }, TODAY)
    view.dayStateManager.setHidden([...view.dayStateManager.getHidden(TODAY), { path, instanceId: null, hiddenAt: Date.now() }], TODAY)
    await pass(1_000)
  }

  beforeEach(() => {
    jest.useFakeTimers({ now: new Date(2026, 11, 16, 13, 0, 0) })
    vault = new NoteVault()
    const files = vault.app.vault
    const { getAbstractFileByPath, read: readNow, modify } = files
    // Obsidian hands out the same folder object every time, and a class of its own.
    const folders = new Map<string, TFolder>()
    files.getAbstractFileByPath = (path: string) => {
      const found = getAbstractFileByPath(path)
      if (!found || !('children' in found)) return found
      const same = folders.get(path) ?? (Object.create(TFolder.prototype) as TFolder)
      folders.set(path, same)
      return Object.assign(same, found)
    }
    const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
    files.read = async (file: TFile) => {
      await wait(3)
      return readNow(file)
    }
    files.modify = async (file: TFile, text: string) => {
      await wait(5)
      await modify(file, text)
    }
  })

  afterEach(async () => {
    await closeView(view)
    paths.dispose()
    document.body.empty()
    jest.useRealTimers()
  })

  describe.each([['with an ID', 'tc-a'], ['without an ID', undefined]])('%s', (_, id) => {
    const all = (path: string) => ({ hidden: [path], copies: [path], removed: [path], recipes: [`task:${id ?? path}`] })

    test('saves the new path when duplicating a copy selected before reload and rename', async () => {
      vault.write(`${LOG}/old.md`, '')
      note(A, id)
      await open()
      await copy(A)
      const { instanceId } = day().duplicatedInstances[0]
      view.taskList.querySelector<HTMLElement>(`[data-instance-id="${instanceId}"]`)!.click()
      await done(view.loadTasks())
      vault.rename(A, B)
      await pass(3_000)
      expect(kept().copies).toEqual([B])

      await done(view.duplicateSelectedTask())

      expect(kept().copies).toEqual([B, B])
    })

    test('keeps a copy of a copy when another note takes the old name during the rename', async () => {
      seedRuns(id)
      const completed = {
        taskPath: C, taskTitle: 'C', taskId: 'tc-c', instanceId: 'done-c', slotKey: 'none',
        startTime: '09:00:00', stopTime: '09:10:00', durationSec: 600, isCompleted: true,
      }
      vault.write(`${LOG}/2026-06-tasks.json`, JSON.stringify({ taskExecutions: { '2026-06-01': [completed] }, dailySummary: {} }))
      note(A, id)
      await open()
      await copy(A)
      vault.rename(A, B)
      await pass(10)
      expect(runs()).toContain(A)
      vault.note(A, { tags: ['task'], target_date: TODAY, taskId: 'tc-new' }, 'Another note')
      const replacement = vault.files.get(A)!.text
      const first = view.taskInstances.find((inst) => inst.isDuplicate && inst.task.path === B)!
      await done((view as unknown as Inner).duplicateInstance(first), 20_000)

      expect(day().duplicatedInstances.map((entry) => [entry.originalPath, entry.originalTaskId]))
        .toEqual([[B, id], [B, id]])
      await done(view.loadTasks())
      const copies = view.taskInstances.filter((inst) => inst.isDuplicate)
      expect(copies).toHaveLength(2)
      for (const inst of copies) expect(inst.task.file).toBe(vault.files.get(B)!.file)
      expect(vault.files.get(A)!.text).toBe(replacement)
      expect(runs()).toEqual(Array(12).fill(B))
      expect(read('2026-06-tasks.json')).toMatchObject({ taskExecutions: { '2026-06-01': [completed] } })
    })

    test.each([10, 30])('takes its past runs to the last name when it is renamed again after %i ms', async (gap) => {
      seedRuns(id)
      note(A, id)
      await open()
      vault.rename(A, B)
      await pass(gap)
      vault.rename(B, C)
      await pass(20_000)
      expect(runs()).toEqual(Array(12).fill(C))
    })

    test('takes its day along when the log folder is chosen after the rename', async () => {
      vault.write(`${LOG}/old.md`, '')
      note(A, id)
      await open()
      await changeDay(A, id)
      await moveToSlot(A)
      await closeView(view)
      paths.dispose()
      vault.write(`${OTHER_LOG}/old.md`, '')
      await open({ task: 'Task', project: 'Project' })
      expect(paths.peekGroupFolderPath('log')).toBeNull()

      vault.rename(A, B)
      await pass(3_000)
      expect(kept()).toEqual(all(A))
      await done(paths.chooseFolderName('log', 'Logs'), 3_000)

      expect(kept()).toEqual(all(B))
      expect(day().slotOverrides).toEqual({ [id ?? B]: EVENING })
    })
  })

  test.each([10, 30])('with an ID takes its past runs along when another note takes the name between, %i ms after', async (gap) => {
    seedRuns('tc-a')
    note(A, 'tc-a')
    await open()
    vault.rename(A, B)
    await pass(gap)
    vault.rename(B, C)
    await pass(1)
    note(B, 'tc-new')
    await pass(20_000)
    expect(runs()).toEqual(Array(12).fill(C))
  })

  describe('with a time slot under its name beside that under its ID', () => {
    const slots = { [A]: NOON, 'tc-a': EVENING }
    const all = (path: string) => ({ hidden: [path], copies: [path], removed: [path], recipes: ['task:tc-a'] })

    beforeEach(() => {
      vault.write(`${OTHER_LOG}/old.md`, '')
      seedDay({ slotOverrides: slots })
      note(A, 'tc-a')
    })

    test('takes the rest of its day along', async () => {
      await open({ task: 'Task', project: 'Project', log: 'Logs' })
      await changeDay(A, 'tc-a')
      vault.rename(A, B)
      await pass(5_000)
      expect(kept()).toEqual(all(B))
      expect(day().slotOverrides).toEqual(slots)
    })

    test('takes the rest of its day along when the log folder is chosen after the rename', async () => {
      await open({ task: 'Task', project: 'Project', log: 'Logs' })
      await changeDay(A, 'tc-a')
      await closeView(view)
      paths.dispose()
      await open({ task: 'Task', project: 'Project' })
      vault.rename(A, B)
      await pass(3_000)
      await done(paths.chooseFolderName('log', 'Logs'), 3_000)
      expect(kept()).toEqual(all(B))
      expect(day().slotOverrides).toEqual(slots)
    })
  })

  test('without an ID leaves the day of the note that had its name before, and what does not say when it was put there', async () => {
    note(A)
    await open()
    await copy(A)
    await moveToSlot(A)
    vault.remove(A)
    await pass(2_000)
    await closeView(view)
    paths.dispose()
    const before = day()
    seedDay({
      ...before,
      hiddenRoutines: [A],
      deletedInstances: [{ path: A, instanceId: 'old-removed', deletionType: 'temporary' }],
      duplicatedInstances: [...before.duplicatedInstances, { instanceId: 'old-copy', originalPath: A, slotKey: 'none' }],
    })
    await open()
    note(A)
    await pass(3_000)
    await changeDay(A)

    vault.rename(A, B)
    await pass(5_000)

    expect(kept()).toEqual({ hidden: [A, B], copies: [A, A, B], removed: [A, B], recipes: [`task:${B}`] })
    expect(day().slotOverrides).toEqual({ [A]: EVENING })
  })

  describe.each([
    ['with an ID', 'tc-a', false],
    ['with an ID, and a time slot under its name beside that under the ID', 'tc-a', true],
    ['without an ID', undefined, false],
    ['without an ID, which had the name after another note', undefined, true],
  ])('%s', (_, id, slotsStay) => {
    test('leaves the day of a new note that takes its name while its past runs are being renamed', async () => {
      if (slotsStay) vault.write(`${OTHER_LOG}/old.md`, '')
      if (id && slotsStay) seedDay({ slotOverrides: { [A]: NOON, 'tc-a': EVENING } })
      if (!id && slotsStay) note(A)
      else note(A, id)
      seedRuns(id)
      await open(slotsStay ? { task: 'Task', project: 'Project', log: 'Logs' } : undefined)
      if (!id && slotsStay) {
        await moveToSlot(A)
        vault.remove(A)
        await pass(2_000)
        note(A)
        await pass(3_000)
      }
      await changeDay(A, id)
      setOrder(A, 100)

      vault.rename(A, B)
      await pass(10)
      expect(runs()).toContain(A)
      const next = id && 'tc-new'
      note(A, next)
      const { deletedInstances, duplicatedInstances } = view.getCurrentDayState()
      deletedInstances.push({ path: A, instanceId: 'new-removed', deletionType: 'temporary', deletedAt: Date.now() })
      duplicatedInstances.push({ instanceId: 'new-copy', originalPath: A, slotKey: 'none', timestamp: Date.now(), createdMillis: Date.now() })
      setOrder(A, 200, NOON)
      view.dayStateManager.setRecipeProgress(`task:${next ?? A}::${OTHER_RECIPE}`, { recipePath: OTHER_RECIPE, checkedStepIds: ['2'], updatedAt: Date.now() }, TODAY)
      view.dayStateManager.setHidden([...view.dayStateManager.getHidden(TODAY), { path: A, instanceId: null, hiddenAt: Date.now() }], TODAY)
      await pass(20_000)

      expect(kept()).toEqual({ hidden: [B, A], copies: [B, A], removed: [B, A], recipes: [`task:${id ?? B}`, `task:${next ?? A}`] })
      expect(day().orders).toMatchObject({ [`${B}::none`]: 100, [`${A}::${NOON}`]: 200 })
    })
  })

  describe('when another note took its name before the log folder was chosen', () => {
    const P = A
    const X = `${TASKS}/X.md`

    async function undecided() {
      await closeView(view)
      paths.dispose()
      vault.write(`${OTHER_LOG}/old.md`, '')
      await open({ task: 'Task', project: 'Project' })
      expect(paths.peekGroupFolderPath('log')).toBeNull()
    }

    test('takes its own day along, and the other note takes its own', async () => {
      note(P, 'tc-p')
      note(B, 'tc-q')
      await open()
      await changeDay(P, 'tc-p')
      await copy(B)
      await undecided()

      vault.rename(P, X)
      await pass(50)
      vault.rename(B, A)
      await pass(3_000)
      await done(paths.chooseFolderName('log', 'Logs'), 3_000)

      expect(kept()).toEqual({ hidden: [X], copies: [X, A], removed: [X], recipes: ['task:tc-p'] })
    })

    test('the other note does not take the place of what was left there', async () => {
      seedDay({
        slotOverrides: { [A]: NOON, [B]: EVENING },
        slotOverridesMeta: { [A]: { slotKey: NOON, updatedAt: 1 }, [B]: { slotKey: EVENING, updatedAt: 2 } },
        orders: { [`${A}::none`]: 100, [`${B}::none`]: 200 },
        ordersMeta: { [`${A}::none`]: { order: 100, updatedAt: 1 }, [`${B}::none`]: { order: 200, updatedAt: 2 } },
        recipeProgress: {
          [`task:${A}::${RECIPE}`]: { recipePath: RECIPE, checkedStepIds: ['1'], updatedAt: 1 },
          [`task:${B}::${RECIPE}`]: { recipePath: RECIPE, checkedStepIds: ['2'], updatedAt: 2 },
        },
        hiddenRoutines: [{ path: B, instanceId: null, hiddenAt: 3 }],
      })
      // Without an ID, and not moved to a slot since the start: its rename is not taken up later.
      note(P)
      note(B, 'tc-q')
      await open()
      await undecided()
      const before = day()

      vault.rename(P, X)
      await pass(50)
      vault.rename(B, A)
      await pass(3_000)
      await done(paths.chooseFolderName('log', 'Logs'), 3_000)

      expect(day()).toMatchObject({
        slotOverrides: before.slotOverrides, slotOverridesMeta: before.slotOverridesMeta,
        orders: before.orders, ordersMeta: before.ordersMeta, recipeProgress: before.recipeProgress,
      })
      expect(kept().hidden).toEqual([A])
    })
  })
})
