/**
 * An open TaskChute view redraws when task notes change outside it: a note
 * made by hand, by tco or by a sync, a note removed, or its properties edited
 * (LEV-627).
 */
import type { TaskChuteView } from '@/features/core/views/TaskChuteView'
import type { TaskInstance } from '@/types'
import { closeView, countLoads, drawnRows, NoteVault, openView, row, TASKS, todayKey } from './noteEventsHarness'

const SETTLE_MS = 500
/** The longest a change waits to be drawn while others keep arriving. */
const MOST_WAIT_MS = 3_000

function task(more: Record<string, unknown> = {}): Record<string, unknown> {
  return { tags: ['task'], target_date: todayKey(), ...more }
}

interface ViewInternals {
  taskCreationController: { createNewTask(name: string, estimatedMinutes: number): Promise<boolean> }
  taskMutationService: { moveInstanceToSlot(inst: TaskInstance, slot: string): Promise<void> }
  updateTaskReminderTime(inst: TaskInstance, time: string | null): Promise<void>
}

const internals = (view: TaskChuteView) => view as unknown as ViewInternals

const taskNoteWrites = (vault: NoteVault) => vault.noteWrites.filter((path) => path.startsWith(`${TASKS}/`)).length

describe('TaskChuteView redraws on task note changes (LEV-627)', () => {
  let vault: NoteVault
  let view: TaskChuteView | null

  beforeEach(() => {
    jest.useFakeTimers({ now: new Date(2026, 11, 16, 7, 0, 0) })
    vault = new NoteVault()
    view = null
  })

  afterEach(async () => {
    if (view) await closeView(view)
    jest.useRealTimers()
  })

  async function open(): Promise<TaskChuteView> {
    view = await openView(vault)
    await jest.advanceTimersByTimeAsync(SETTLE_MS)
    return view
  }

  test('a note made outside the view shows as a row without reopening it', async () => {
    vault.note(`${TASKS}/Write report.md`, task({ scheduled_time: '09:00' }))
    const view = await open()

    vault.note(`${TASKS}/Call the bank.md`, task({ scheduled_time: '13:00' }))
    await jest.advanceTimersByTimeAsync(SETTLE_MS)

    expect(drawnRows(view)).toEqual([
      { path: `${TASKS}/Write report.md`, slot: '8:00-12:00', name: 'Write report' },
      { path: `${TASKS}/Call the bank.md`, slot: '12:00-16:00', name: 'Call the bank' },
    ])
  })

  test('a new note shows even before the metadata cache has read it', async () => {
    const view = await open()

    vault.note(`${TASKS}/Call the bank.md`, task({ scheduled_time: '13:00' }), '\n# Note\n', { indexed: false })
    await jest.advanceTimersByTimeAsync(SETTLE_MS)

    expect(drawnRows(view).map((drawn) => drawn.name)).toEqual(['Call the bank'])
  })

  test('the redrawn list is the one reopening the view would show, a task for an hour gone by included', async () => {
    jest.setSystemTime(new Date(2026, 11, 16, 13, 0, 0))
    vault.note(`${TASKS}/Write report.md`, task({ scheduled_time: '14:00' }))
    const view = await open()

    vault.note(`${TASKS}/Call the bank.md`, task({ scheduled_time: '09:00' }))
    await jest.advanceTimersByTimeAsync(SETTLE_MS)

    const reopened = await openView(vault)
    expect(drawnRows(view)).toEqual(drawnRows(reopened))
    expect(drawnRows(view).find((drawn) => drawn.name === 'Call the bank')?.slot).toBe('12:00-16:00')
    await closeView(reopened)
  })

  test('a note made in a folder under the task folder shows too', async () => {
    const view = await open()

    vault.note(`${TASKS}/Errands/Buy stamps.md`, task({ scheduled_time: '09:00' }))
    await jest.advanceTimersByTimeAsync(SETTLE_MS)

    expect(drawnRows(view)).toEqual([
      { path: `${TASKS}/Errands/Buy stamps.md`, slot: '8:00-12:00', name: 'Buy stamps' },
    ])
  })

  test('properties edited outside the view show on its row', async () => {
    const path = `${TASKS}/Write report.md`
    vault.note(path, task({ scheduled_time: '09:00' }))
    const view = await open()

    vault.note(path, task({ scheduled_time: '14:00', title: 'Write the annual report', estimatedMinutes: 45 }))
    await jest.advanceTimersByTimeAsync(SETTLE_MS)

    expect(drawnRows(view)).toEqual([
      { path, slot: '12:00-16:00', name: 'Write the annual report' },
    ])
    expect(row(view, path).task.frontmatter).toEqual(expect.objectContaining({ estimatedMinutes: 45 }))
  })

  test('each later edit of the same note\'s properties shows too', async () => {
    const path = `${TASKS}/Write report.md`
    vault.note(path, task({ scheduled_time: '09:00' }))
    const view = await open()

    for (const [title, time, slot] of [
      ['Write the report', '14:00', '12:00-16:00'],
      ['Write the annual report', '14:00', '12:00-16:00'],
      ['Write the annual report', '09:30', '8:00-12:00'],
    ]) {
      vault.note(path, task({ scheduled_time: time, title }))
      await jest.advanceTimersByTimeAsync(SETTLE_MS)
      expect(drawnRows(view)).toEqual([{ path, slot, name: title }])
    }
  })

  test('a property edit and its undo both show, and a body save between them does not redraw', async () => {
    const path = `${TASKS}/Write report.md`
    vault.note(path, task({ scheduled_time: '09:00' }))
    const view = await open()
    const loads = countLoads(view)

    vault.note(path, task({ scheduled_time: '14:00' }))
    await jest.advanceTimersByTimeAsync(SETTLE_MS)
    expect(drawnRows(view)).toEqual([{ path, slot: '12:00-16:00', name: 'Write report' }])
    expect(loads.count).toBe(1)

    vault.note(path, task({ scheduled_time: '14:00' }), '\nFirst line')
    await jest.advanceTimersByTimeAsync(SETTLE_MS * 2)
    expect(loads.count).toBe(1)

    vault.note(path, task({ scheduled_time: '09:00' }), '\nFirst line')
    await jest.advanceTimersByTimeAsync(SETTLE_MS)
    expect(drawnRows(view)).toEqual([{ path, slot: '8:00-12:00', name: 'Write report' }])
    expect(loads.count).toBe(2)
  })

  test.each([
    ['renamed in the task folder', `${TASKS}/Write the report.md`],
    ['moved out of the task folder', 'Elsewhere/Write report.md'],
  ])('a note %s, edited and put back, shows its properties edited back to how they were', async (_, away) => {
    const path = `${TASKS}/Write report.md`
    vault.note(path, task({ scheduled_time: '09:00' }))
    const view = await open()

    vault.rename(path, away)
    await jest.advanceTimersByTimeAsync(SETTLE_MS)
    vault.note(away, task({ scheduled_time: '14:00' }))
    await jest.advanceTimersByTimeAsync(SETTLE_MS)
    vault.rename(away, path)
    await jest.advanceTimersByTimeAsync(SETTLE_MS)
    expect(drawnRows(view)).toEqual([{ path, slot: '12:00-16:00', name: 'Write report' }])

    vault.note(path, task({ scheduled_time: '09:00' }))
    await jest.advanceTimersByTimeAsync(SETTLE_MS)

    expect(drawnRows(view)).toEqual([{ path, slot: '8:00-12:00', name: 'Write report' }])
  })

  test('notes in a folder renamed, edited and renamed back show their properties edited back to how they were', async () => {
    const path = `${TASKS}/Errands/Buy stamps.md`
    const away = `${TASKS}/Chores/Buy stamps.md`
    vault.note(path, task({ scheduled_time: '09:00' }))
    const view = await open()

    vault.rename(`${TASKS}/Errands`, `${TASKS}/Chores`)
    vault.note(away, task({ scheduled_time: '14:00' }))
    await jest.advanceTimersByTimeAsync(SETTLE_MS)
    expect(drawnRows(view)).toEqual([{ path: away, slot: '12:00-16:00', name: 'Buy stamps' }])
    vault.rename(`${TASKS}/Chores`, `${TASKS}/Errands`)

    vault.note(path, task({ scheduled_time: '09:00' }))
    await jest.advanceTimersByTimeAsync(SETTLE_MS)

    expect(drawnRows(view)).toEqual([{ path, slot: '8:00-12:00', name: 'Buy stamps' }])
  })

  test('notes in a folder renamed outside the view show at their new paths, with nothing else changed', async () => {
    vault.note(`${TASKS}/Errands/Buy stamps.md`, task({ scheduled_time: '09:00' }))
    const view = await open()

    vault.rename(`${TASKS}/Errands`, `${TASKS}/Chores`)
    await jest.advanceTimersByTimeAsync(SETTLE_MS)

    expect(drawnRows(view).map((drawn) => drawn.path)).toEqual([`${TASKS}/Chores/Buy stamps.md`])
  })

  test('a note removed outside the view leaves the list', async () => {
    vault.note(`${TASKS}/Write report.md`, task({ scheduled_time: '09:00' }))
    vault.note(`${TASKS}/Call the bank.md`, task({ scheduled_time: '13:00' }))
    const view = await open()

    vault.remove(`${TASKS}/Write report.md`)
    await jest.advanceTimersByTimeAsync(SETTLE_MS)

    expect(drawnRows(view).map((drawn) => drawn.path)).toEqual([`${TASKS}/Call the bank.md`])
  })

  test('50 notes arriving at once, as after a sync, redraw once', async () => {
    const view = await open()
    const loads = countLoads(view)

    for (let i = 0; i < 50; i += 1) {
      vault.note(`${TASKS}/Synced ${String(i).padStart(2, '0')}.md`, task({ scheduled_time: '09:00' }))
      if (i % 10 === 9) await jest.advanceTimersByTimeAsync(SETTLE_MS - 100)
    }
    vault.note(`${TASKS}/Synced 00.md`, task({ scheduled_time: '13:00' }))
    expect(loads.count).toBe(0)

    await jest.advanceTimersByTimeAsync(SETTLE_MS)
    await jest.advanceTimersByTimeAsync(10_000)

    expect(loads.count).toBe(1)
    expect(drawnRows(view)).toHaveLength(50)
    expect(drawnRows(view).find((drawn) => drawn.name === 'Synced 00')?.slot).toBe('12:00-16:00')
  })

  test('notes that keep arriving without a pause are each drawn within 3 seconds', async () => {
    const view = await open()
    const loads = countLoads(view)
    const arrived = new Map<string, number>()
    const started = Date.now()

    for (let i = 0; i < 20; i += 1) {
      const name = `Synced ${String(i).padStart(2, '0')}`
      vault.note(`${TASKS}/${name}.md`, task({ scheduled_time: '09:00' }))
      arrived.set(name, Date.now())
      await jest.advanceTimersByTimeAsync(400)
      const drawn = new Set(drawnRows(view).map((drawn) => drawn.name))
      const late = [...arrived].filter(([name, at]) => !drawn.has(name) && Date.now() - at > MOST_WAIT_MS)
      expect(late).toEqual([])
    }

    expect(Date.now() - started).toBe(8_000)
    expect(loads.count).toBe(2)
    await jest.advanceTimersByTimeAsync(SETTLE_MS)
    expect(loads.count).toBe(3)
    expect(drawnRows(view)).toHaveLength(20)
  }, 15_000)

  test('notes outside the task folder, and files that are not notes, do not redraw', async () => {
    const view = await open()
    const loads = countLoads(view)

    vault.note('TaskChute/Project/Launch.md', { tags: ['project'] })
    vault.note('Daily/2026-12-16.md', task())
    vault.note('TaskChute/Task-archive/Old.md', task())
    vault.write(`${TASKS}/diagram.png`, 'binary')
    vault.note('Daily/2026-12-16.md', task({ title: 'Changed' }))
    vault.remove('TaskChute/Project/Launch.md')
    await jest.advanceTimersByTimeAsync(10_000)

    expect(loads.count).toBe(0)
  })

  test('typing in the body of a task note does not redraw, from the first save after opening on', async () => {
    const path = `${TASKS}/Write report.md`
    vault.note(path, task({ scheduled_time: '09:00' }))
    const view = await open()
    const loads = countLoads(view)

    for (const body of ['\nFirst line', '\nFirst line\nSecond line', '\nFirst line\nSecond line\n#task']) {
      vault.note(path, task({ scheduled_time: '09:00' }), body)
      await jest.advanceTimersByTimeAsync(SETTLE_MS * 2)
    }
    expect(loads.count).toBe(0)

    vault.note(path, task({ scheduled_time: '10:00' }), '\nFirst line')
    await jest.advanceTimersByTimeAsync(SETTLE_MS)
    expect(loads.count).toBe(1)
  })

  test('a note in the task folder becomes a row when #task is typed in its body, and leaves when it is taken out', async () => {
    const path = `${TASKS}/Write report.md`
    vault.note(path, { target_date: todayKey() }, '\nDraft')
    const view = await open()
    expect(drawnRows(view)).toEqual([])

    vault.note(path, { target_date: todayKey() }, '\nDraft #task')
    await jest.advanceTimersByTimeAsync(SETTLE_MS)
    expect(drawnRows(view).map((drawn) => drawn.name)).toEqual(['Write report'])

    vault.note(path, { target_date: todayKey() }, '\nDraft')
    await jest.advanceTimersByTimeAsync(SETTLE_MS)
    expect(drawnRows(view)).toEqual([])
  })

  test('the view\'s own new task redraws once more at most, and that redraw writes no note', async () => {
    vault.note(`${TASKS}/Write report.md`, task({ scheduled_time: '09:00' }))
    const view = await open()
    const loads = countLoads(view)

    await internals(view).taskCreationController.createNewTask('Call the bank', 30)
    expect(loads.count).toBe(1)
    const writes = taskNoteWrites(vault)

    await jest.advanceTimersByTimeAsync(SETTLE_MS)
    await jest.advanceTimersByTimeAsync(60_000)

    expect(loads.count).toBe(2)
    expect(taskNoteWrites(vault)).toBe(writes)
    expect(drawnRows(view).map((drawn) => drawn.name)).toEqual(['Call the bank', 'Write report'])
  })

  test('the view\'s own property write redraws once more at most, and that redraw writes no note', async () => {
    const path = `${TASKS}/Write report.md`
    vault.note(path, task({ scheduled_time: '09:00' }))
    const view = await open()
    const loads = countLoads(view)

    await internals(view).updateTaskReminderTime(row(view, path), '08:50')
    const writes = taskNoteWrites(vault)
    await jest.advanceTimersByTimeAsync(SETTLE_MS)
    await jest.advanceTimersByTimeAsync(60_000)

    expect(loads.count).toBe(1)
    expect(taskNoteWrites(vault)).toBe(writes)
    expect(vault.frontmatter(path)).toEqual(expect.objectContaining({ reminder_time: '08:50' }))
  })

  test('a task stopped while the list reloads shows as done', async () => {
    const path = `${TASKS}/Write report.md`
    vault.note(path, task({ scheduled_time: '09:00' }))
    const view = await open()
    await view.startInstance(row(view, path))
    const log = view.executionLogService
    const save = log.saveTaskLog.bind(log)
    // The reload falls between the end of the timer and the entry in the log.
    jest.spyOn(log, 'saveTaskLog').mockImplementationOnce(async (...entry) => {
      await view.reloadTasksAndRestore()
      expect(row(view, path).state).toBe('idle')
      return save(...entry)
    })

    await view.stopInstance(row(view, path))

    expect(row(view, path).state).toBe('done')
  })

  test('a task stopped after a reload emptied the list shows as done', async () => {
    const path = `${TASKS}/Write report.md`
    vault.note(path, task({ scheduled_time: '09:00' }))
    const view = await open()
    await view.startInstance(row(view, path))
    const shown = row(view, path)
    let stopped: Promise<void> | undefined
    // The row stays on screen, and can be pressed, until the reload draws the new list.
    jest.spyOn(view, 'restoreRunningTaskState').mockImplementationOnce(() => {
      stopped = view.stopInstance(shown)
      return Promise.resolve()
    })

    await view.reloadTasksAndRestore()
    await stopped

    expect(row(view, path).state).toBe('done')
  })

  test('starting and stopping a task writes no note and so causes no redraw of its own', async () => {
    const path = `${TASKS}/Write report.md`
    vault.note(path, task({ scheduled_time: '09:00' }))
    const view = await open()
    const loads = countLoads(view)
    const writes = taskNoteWrites(vault)

    await view.startInstance(row(view, path))
    await jest.advanceTimersByTimeAsync(60_000)
    await view.stopInstance(row(view, path))
    await jest.advanceTimersByTimeAsync(60_000)

    expect(taskNoteWrites(vault)).toBe(writes)
    expect(loads.count).toBe(0)
  })

  test('a running timer keeps running, from the same start, through a redraw', async () => {
    const path = `${TASKS}/Write report.md`
    vault.note(path, task({ scheduled_time: '09:00' }))
    const view = await open()
    await view.startInstance(row(view, path))
    const startedAt = row(view, path).startTime?.getTime()
    await jest.advanceTimersByTimeAsync(5 * 60_000)

    vault.note(`${TASKS}/Call the bank.md`, task({ scheduled_time: '13:00' }))
    await jest.advanceTimersByTimeAsync(SETTLE_MS)

    expect(drawnRows(view).map((drawn) => drawn.name)).toEqual(['Write report', 'Call the bank'])
    expect(row(view, path).state).toBe('running')
    expect(row(view, path).startTime?.getTime()).toBe(startedAt)
    expect(view.currentInstance?.task.path).toBe(path)
    const timer = view.taskList.querySelector(`[data-task-path="${path}"] .task-timer-display`)
    const before = timer?.textContent
    await jest.advanceTimersByTimeAsync(2_000)
    expect(view.taskList.querySelector(`[data-task-path="${path}"] .task-timer-display`)?.textContent).not.toBe(before)
  })

  test('a change that arrives while the list is loading is drawn after it, never in a second load at once', async () => {
    vault.note(`${TASKS}/Write report.md`, task({ scheduled_time: '09:00' }))
    const view = await open()
    const loads = countLoads(view)
    const load = view.loadTasks.bind(view)
    let arrivedMidLoad = false
    view.loadTasks = async (options) => {
      const loading = load(options)
      if (!arrivedMidLoad) {
        arrivedMidLoad = true
        vault.note(`${TASKS}/Late arrival.md`, task({ scheduled_time: '13:00' }))
        await jest.advanceTimersByTimeAsync(SETTLE_MS)
      }
      await loading
    }

    vault.note(`${TASKS}/Call the bank.md`, task({ scheduled_time: '13:00' }))
    await jest.advanceTimersByTimeAsync(SETTLE_MS)
    await jest.advanceTimersByTimeAsync(10_000)

    expect(loads.mostAtOnce).toBe(1)
    expect(loads.count).toBe(2)
    expect(drawnRows(view).map((drawn) => drawn.name)).toEqual(['Write report', 'Call the bank', 'Late arrival'])
  })

  test('a change that settles while a row is dragged is drawn after the drop', async () => {
    vault.note(`${TASKS}/Write report.md`, task({ scheduled_time: '09:00' }))
    vault.note(`${TASKS}/Call the bank.md`, task({ scheduled_time: '09:00' }))
    const view = await open()
    const loads = countLoads(view)
    const dragged = view.taskList.querySelector<HTMLElement>(`[data-task-path="${TASKS}/Write report.md"]`)
    const under = view.taskList.querySelector<HTMLElement>(`[data-task-path="${TASKS}/Call the bank.md"]`)
    const grip = dragged?.querySelector<HTMLElement>('.drag-handle')
    if (!dragged || !under || !grip) throw new Error('rows not drawn')
    const hitTest = jest.spyOn(document, 'elementFromPoint').mockReturnValue(under)
    const pointer = (type: string, clientY: number) =>
      new PointerEvent(type, { bubbles: true, cancelable: true, clientX: 10, clientY, pointerId: 1, isPrimary: true })

    grip.dispatchEvent(pointer('pointerdown', 5))
    grip.dispatchEvent(pointer('pointermove', 45))
    vault.note(`${TASKS}/Late arrival.md`, task({ scheduled_time: '13:00' }))
    await jest.advanceTimersByTimeAsync(SETTLE_MS * 4)

    expect(loads.count).toBe(0)
    expect(view.taskList.contains(grip)).toBe(true)

    grip.dispatchEvent(pointer('pointerup', 45))
    hitTest.mockRestore()
    await jest.advanceTimersByTimeAsync(SETTLE_MS)

    expect(document.querySelectorAll('.task-item-drag-ghost')).toHaveLength(0)
    expect(drawnRows(view).map((drawn) => drawn.name)).toEqual(['Call the bank', 'Write report', 'Late arrival'])
  })

  test('a sync that brings a new note just before an older day state keeps the slot a row was moved to here', async () => {
    const path = `${TASKS}/Write report.md`
    vault.note(path, task({ scheduled_time: '09:00' }))
    vault.note(`${TASKS}/Call the bank.md`, task({ scheduled_time: '09:30' }))
    const view = await open()
    await view.saveTaskOrders()
    const older = [...vault.files].filter(([name]) => name.endsWith('-state.json')).map(([name, { text }]) => [name, text])
    expect(older).toHaveLength(1)
    await jest.advanceTimersByTimeAsync(60_000)
    await internals(view).taskMutationService.moveInstanceToSlot(row(view, path), '16:00-0:00')
    await jest.advanceTimersByTimeAsync(SETTLE_MS)

    vault.note(`${TASKS}/Synced.md`, task({ scheduled_time: '13:00' }))
    await jest.advanceTimersByTimeAsync(100)
    for (const [name, text] of older) vault.write(name, text)
    await jest.advanceTimersByTimeAsync(5_000)

    const expected = [
      { path: `${TASKS}/Call the bank.md`, slot: '8:00-12:00', name: 'Call the bank' },
      { path: `${TASKS}/Synced.md`, slot: '12:00-16:00', name: 'Synced' },
      { path, slot: '16:00-0:00', name: 'Write report' },
    ]
    expect(drawnRows(view)).toEqual(expected)
    const reopened = await openView(vault)
    expect(drawnRows(reopened)).toEqual(expected)
    await closeView(reopened)
  })

  test('a closed view does not redraw, and stops listening for note changes', async () => {
    const view = await open()
    const loads = countLoads(view)

    vault.note(`${TASKS}/Call the bank.md`, task({ scheduled_time: '13:00' }))
    await closeView(view)
    await jest.advanceTimersByTimeAsync(10_000)
    vault.note(`${TASKS}/Later.md`, task({ scheduled_time: '13:00' }))
    vault.remove(`${TASKS}/Later.md`)
    expect(jest.getTimerCount()).toBe(0)
    await jest.advanceTimersByTimeAsync(10_000)

    expect(loads.count).toBe(0)
  })

  test('a view closed while a row is dragged leaves nothing waiting to redraw it', async () => {
    vault.note(`${TASKS}/Write report.md`, task({ scheduled_time: '09:00' }))
    vault.note(`${TASKS}/Call the bank.md`, task({ scheduled_time: '09:00' }))
    const view = await open()
    const loads = countLoads(view)
    const under = view.taskList.querySelector<HTMLElement>(`[data-task-path="${TASKS}/Call the bank.md"]`)
    const grip = view.taskList.querySelector<HTMLElement>(`[data-task-path="${TASKS}/Write report.md"] .drag-handle`)
    if (!under || !grip) throw new Error('rows not drawn')
    const hitTest = jest.spyOn(document, 'elementFromPoint').mockReturnValue(under)
    const pointer = (type: string, clientY: number) =>
      new PointerEvent(type, { bubbles: true, cancelable: true, clientX: 10, clientY, pointerId: 1, isPrimary: true })
    grip.dispatchEvent(pointer('pointerdown', 5))
    grip.dispatchEvent(pointer('pointermove', 45))
    vault.note(`${TASKS}/Late arrival.md`, task({ scheduled_time: '13:00' }))

    await closeView(view)
    await jest.advanceTimersByTimeAsync(5 * 60_000)

    expect(jest.getTimerCount()).toBe(0)
    expect(loads.count).toBe(0)
    grip.dispatchEvent(pointer('pointerup', 45))
    hitTest.mockRestore()
  })
})
