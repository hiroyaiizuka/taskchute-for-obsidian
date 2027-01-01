import type { TaskChuteView } from '@/features/core/views/TaskChuteView'
import type { TaskInstance } from '@/types'
import { flush } from './aiRunTurnsHarness'
import { Obsidian, TASKS } from './renamedNoteHarness'

let app: Obsidian
let path: string
let view: TaskChuteView

beforeEach(async () => {
  app = new Obsidian()
  path = app.humanTask('Write', 'tc-write')
  view = await app.openView()
})

afterEach(() => {
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
  app.closeViews()
  jest.useRealTimers()
  jest.restoreAllMocks()
})

function openMenu(row: TaskInstance) {
  view.taskSettingsTooltipController.show(row, document.createElement('button'))
  const item = Array.from(document.querySelectorAll<HTMLElement>('.task-settings-tooltip .tooltip-item'))
    .find(el => el.textContent?.includes('Reset to not started'))
  if (!item) throw new Error('Missing reset action')
  return async () => {
    item.click()
    await flush()
  }
}

function resetDuringReload(row: TaskInstance) {
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const load = view.loadTasks.bind(view)
  jest.spyOn(view, 'loadTasks').mockImplementationOnce(async options => {
    await gate
    await load(options)
  })
  const reload = view.reloadTasksAndRestore()
  const reset = view['resetTaskToIdle'](row)
  return async () => {
    release()
    await reload
    await reset
  }
}

describe.each(['running', 'done'] as const)('a %s row', state => {
  async function run(board: TaskChuteView, minutes: number) {
    await app.play(path, board)
    app.wait(minutes)
    if (state === 'done') await app.stop(path, board)
    const row = app.row(path, board)
    expect(row.state).toBe(state)
    return row
  }

  test.each(['menu', 'selection', 'during reload', 'menu before opening another view'])(
    'a stale reset preserves the next run and its records (%s)', async source => {
      const other = source === 'menu' ? await app.openView() : undefined
      const old = await run(view, 5)
      const firstStart = old.startTime!.getTime()
      let finishReset: () => Promise<void>
      let board: TaskChuteView
      if (source === 'selection') {
        board = view
        view['taskSelectionController'].select(old, document.createElement('div'))
        await view.reloadTasksAndRestore()
        finishReset = () => view.resetSelectedTask()
      } else if (source === 'during reload') {
        board = await app.openView()
        finishReset = resetDuringReload(old)
      } else {
        const click = openMenu(old)
        board = other ?? await app.openView()
        if (other) await board.reloadTasksAndRestore()
        finishReset = async () => {
          await view.reloadTasksAndRestore()
          await click()
        }
      }

      await board['resetTaskToIdle'](app.row(path, board))
      await flush()
      app.wait(25)
      const minutes = source === 'during reload' ? 1 : 40
      const next = await run(board, minutes)
      expect(next.instanceId).toBe(old.instanceId)
      expect(next.startTime!.getTime()).not.toBe(firstStart)
      const timers = app.timers()
      const log = app.log()
      expect(timers).toEqual(state === 'running' ? [expect.objectContaining({
        taskPath: path, instanceId: old.instanceId, startTime: next.startTime!.toISOString(),
      })] : [])
      expect(log).toEqual(state === 'done' ? [{ taskPath: path, taskTitle: 'Write', durationSec: minutes * 60 }] : [])

      await finishReset()
      await flush()

      expect(app.timers()).toEqual(timers)
      expect(app.log()).toEqual(log)
      expect(app.row(path).state).toBe(state)
    },
  )

  test('the open menu still resets the same file after a reload and a rename', async () => {
    const old = await run(view, 5)
    const click = openMenu(old)
    await view.reloadTasksAndRestore()
    const renamed = `${TASKS}/Renamed.md`
    await app.vault.rename(path, renamed)
    const current = app.row(renamed)
    expect(current.task.file).toBe(old.task.file)
    expect(current.task.path).not.toBe(old.task.path)
    await click()
    expect(current.state).toBe('idle')
    expect(app.timers()).toEqual([])
    expect(app.log()).toEqual([])
  })
})

test('reset accepts the same start rounded down to seconds in the log', async () => {
  app.wait(0.01)
  await app.play(path)
  app.wait(5)
  await app.stop(path)
  const old = app.row(path)
  await view.reloadTasksAndRestore()
  const current = app.row(path)
  expect(old.startTime!.getMilliseconds()).toBeGreaterThan(0)
  expect(current.startTime!.getMilliseconds()).toBe(0)
  await view['resetTaskToIdle'](old)
  await flush()
  expect(current.state).toBe('idle')
  expect(app.log()).toEqual([])
})

test('the menu does not follow a replacement note at the old path after a rename', async () => {
  await app.play(path)
  const old = app.row(path)
  const click = openMenu(old)
  await view.reloadTasksAndRestore()
  await app.vault.rename(path, `${TASKS}/Renamed.md`)
  app.humanTask('Write', 'tc-new')
  await view.reloadTasksAndRestore()
  await app.play(path)
  const replacement = app.row(path)
  expect(replacement.task.file).not.toBe(old.task.file)
  expect(replacement.state).toBe('running')
  const timer = app.timers().find(t => t.taskPath === path)
  expect(timer).toBeDefined()
  await click()
  expect(replacement.state).toBe('running')
  expect(app.timers()).toContainEqual(timer)
})

test.each(['old', 'current'])('reset refuses a missing start on the %s row only', async missing => {
  await app.play(path)
  const old = app.row(path)
  await view.reloadTasksAndRestore()
  const current = app.row(path)
  const timers = app.timers()
  const target = missing === 'old' ? old : current
  target.startTime = undefined
  const reset = jest.spyOn(view.taskTimeController, 'resetTaskToIdle')
  await view['resetTaskToIdle'](old)
  expect(reset).not.toHaveBeenCalled()
  expect(current.state).toBe('running')
  expect(app.timers()).toEqual(timers)
})

test.each([true, false])('rows without a file require matching paths (same path: %s)', async samePath => {
  await app.play(path)
  app.wait(5)
  await app.stop(path)
  const old = app.row(path)
  await view.reloadTasksAndRestore()
  const current = app.row(path)
  old.task.file = current.task.file = null
  if (!samePath) old.task.path = `${TASKS}/Other.md`
  await view['resetTaskToIdle'](old)
  expect(current.state).toBe(samePath ? 'idle' : 'done')
})
