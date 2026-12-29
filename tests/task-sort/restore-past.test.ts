import { Notice, TFile, TFolder } from 'obsidian'
import { ensureRequiredFolders, initializeServices } from '@/app/serviceFactory'
import type { DayStatePersistenceService } from '@/services/DayStatePersistenceService'
import { Obsidian } from '@tests/features/ai-task/renamedNoteHarness'
import { flush } from '@tests/features/ai-task/aiRunTurnsHarness'

const day = '2026-12-16'
const path = 'TaskChute/Task/Work.md'
const base = `${path}_${day}_base`
const log = 'TaskChute/Log/2026-12-tasks.json'
const state = 'TaskChute/Log/2026-12-state.json'
const other = 'TaskChute/Logs/seed.json'
type Files = [string, string][]

interface DayStateRecord {
  deletedInstances?: Array<{
    instanceId?: string
    path?: string
    deletionType?: string
    timestamp?: number
    deletedAt?: number
    restoredAt?: number
    taskId?: string
  }>
  duplicatedInstances?: Array<{
    instanceId: string
    originalPath?: string
    originalTaskId?: string
    scheduledTime?: string | null
    reminderTime?: string | null
  }>
}

async function open(files: Files, minutesAfterStart = 0) {
  const app = new Obsidian()
  app.wait(minutesAfterStart)
  for (const [p, text] of files) app.vault.put(p, text)
  app.plugin.settings.folderNames = { task: 'Task', log: 'Log' }
  app.plugin.settings.showTaskCreationAdvancedSettings = true
  const vault = app.plugin.app.vault
  const lookup = vault.getAbstractFileByPath.bind(vault)
  const folders = new Map<string, TFolder>()
  vault.getAbstractFileByPath = (p: string) => {
    const file = lookup(p)
    if (!file || file instanceof TFile) return file
    const folder = folders.get(p) ?? (Object.create(TFolder.prototype) as TFolder)
    folders.set(p, folder)
    return Object.assign(folder, file)
  }
  Object.assign(app.plugin.app.workspace, { layoutReady: true })
  const services = await initializeServices(app.plugin as unknown as Parameters<typeof initializeServices>[0])
  Object.assign(app.plugin, services, { taskChuteViews: { getViews: () => app.views } })
  await ensureRequiredFolders(services.pathManager)
  expect(services.pathManager.hasConflictingFolders('log')).toBe(true)
  const view = await app.openView(new Date(2026, 11, 16))
  Object.assign(view, {
    registerDomEvent: (node: HTMLElement, type: string, cb: EventListener) => node.addEventListener(type, cb),
  })
  view.taskList = document.createElement('div')
  view.containerEl.appendChild(view.taskList)
  const settle = async () => {
    await flush()
    await view.executionLogService.ensureReconciled()
    await flush()
  }
  const text = (p: string) => app.vault.files.get(p)?.text
  const current = (): DayStateRecord | undefined =>
    (JSON.parse(text(state) ?? '{}') as { days?: Record<string, DayStateRecord> }).days?.[day]
  const read = async () => {
    const update = jest.spyOn(view.executionLogService, 'updateDailySummaryTotals')
    view['taskListRenderer'].render()
    await update.mock.results[0]?.value
    update.mockRestore()
    await settle()
    const month = JSON.parse(text(log)!) as {
      dailySummary: Record<string, Record<string, unknown>>
      taskExecutions: Record<string, unknown[]>
    }
    return {
      rows: view.taskInstances.map(i => [
        i.state,
        i.instanceId,
        i.task.taskId,
        i.task.file?.path,
        i.comment,
        i.task.scheduledTime,
        i.task.reminder_time,
      ]),
      tasksCount: view.tasks.length,
      dom: Array.from(view.taskList.querySelectorAll('.task-item'), e => e.getAttribute('data-instance-id')),
      summary: month.dailySummary[day],
      runs: month.taskExecutions[day],
      deleted: current()?.deletedInstances ?? [],
      copies: current()?.duplicatedInstances ?? [],
      timers: JSON.parse(text('TaskChute/Log/running-task.json') ?? '[]') as unknown[],
      note: text(path),
      other: text(other),
    }
  }
  const close = (): Files => {
    app.closeViews()
    services.pathManager.dispose()
    document.body.innerHTML = ''
    return Array.from(app.vault.files, ([p, file]): [string, string] => [p, file.text])
  }
  return { app, view, settle, read, close, current }
}

function openRowMenu(session: Awaited<ReturnType<typeof open>>, instanceId: string) {
  const row = Array.from(session.view.taskList.querySelectorAll<HTMLElement>('.task-item')).find(
    e => e.dataset.instanceId === instanceId,
  )!
  row.querySelector<HTMLButtonElement>('.settings-task-button')!.click()
}

async function deleteRow(session: Awaited<ReturnType<typeof open>>, instanceId = base) {
  openRowMenu(session, instanceId)
  document.querySelector<HTMLElement>('.task-settings-tooltip .delete-item')!.click()
  await session.settle()
  Array.from(document.querySelectorAll<HTMLButtonElement>('.modal-container button'))
    .find(e => e.textContent === 'Delete')!
    .click()
  await session.settle()
  await session.view.reloadTasksAndRestore()
}

async function pickWorkInAddModal(session: Awaited<ReturnType<typeof open>>) {
  session.view.taskCreationController.showAddTaskModal()
  const modal = document.querySelector<HTMLElement>('.modal-container')!
  const name = modal.querySelector<HTMLInputElement>('input.form-input')!
  name.value = 'Work'
  name.dispatchEvent(new Event('input', { bubbles: true }))
  name.focus()
  await new Promise(resolve => setTimeout(resolve, 170))
  Array.from(document.querySelectorAll<HTMLElement>('.suggestion-item'))
    .find(e => e.textContent?.includes('Work'))!
    .click()
  await session.settle()
  expect(modal.querySelector<HTMLInputElement>('input[name=taskCreationMode]:checked')?.value).toBe('reuse')
  const submit = modal.querySelector<HTMLButtonElement>('button[type=submit]')!
  const cancel = Array.from(modal.querySelectorAll<HTMLButtonElement>('button')).find(
    btn => btn.textContent?.trim() === 'Cancel',
  )!
  return { modal, submit, cancel }
}

afterEach(() => {
  jest.restoreAllMocks()
  jest.useRealTimers()
  document.body.innerHTML = ''
})

test.each([
  'legacy routine',
  'renamed single',
  'renamed single today',
  'renamed single scheduled',
  'renamed single before write',
  'renamed single after write',
  'renamed single redelete after write',
])('one reuse restores the removed base beside a past completion: %s', async kind => {
  const routine = kind === 'legacy routine'
  const sameDay = kind === 'renamed single today'
  const scheduled = kind === 'renamed single scheduled'
  const redelete = kind === 'renamed single redelete after write'
  const instanceId = routine ? `${path}_${day}_1797375600000_jmob2pepp` : `TaskChute/Task/Old.md_${day}_base`
  const run = {
    taskPath: path,
    taskTitle: routine ? 'Work' : 'Old',
    instanceId,
    executionComment: 'owner',
    startTime: '08:00:00',
    stopTime: '08:05:00',
    durationSec: 300,
  }
  const summary = { totalTasks: 1, completedTasks: 1, totalMinutes: 5, completionRate: 1 }
  const schedule = routine
    ? { isRoutine: true, routine_type: 'daily', routine_interval: 1, routine_enabled: true, routine_start: day }
    : { target_date: day }
  const seed = new Obsidian()
  seed.vault.note(path, { tags: ['task'], taskId: 'tc-B', ...schedule })
  const note = seed.vault.files.get(path)!.text

  const today = await open([
    [path, note],
    [other, '{}'],
    [log, JSON.stringify({ taskExecutions: { [day]: [run] }, dailySummary: { [day]: summary } })],
  ])
  expect((await today.read()).dom).toHaveLength(2)
  await deleteRow(today)
  const removed = await today.read()
  expect(removed.dom).not.toContain(base)
  expect(removed.deleted).toEqual([
    expect.objectContaining({ path, taskId: 'tc-B', instanceId: base, deletionType: 'temporary' }),
  ])

  const reopenMinutes = sameDay ? 1 : 24 * 60
  let next = await open(today.close(), reopenMinutes)
  const beforeReuse = await next.read()
  expect(beforeReuse.dom).not.toContain(base)

  if (redelete) {
    const firstRestore = await pickWorkInAddModal(next)
    firstRestore.submit.click()
    await next.settle()
    const restoredOnce = await next.read()
    expect(restoredOnce.dom.slice().sort()).toEqual([instanceId, base].sort())
    expect(restoredOnce.summary).toMatchObject({ ...summary, totalTasks: 2, completionRate: 0.5 })

    next.app.wait(1)
    await deleteRow(next)
    const redeleted = await next.read()
    const redeletedColdSession = await open(next.close(), reopenMinutes + 2)
    const redeletedCold = await redeletedColdSession.read()
    for (const check of [redeleted, redeletedCold]) {
      expect(check.deleted).toHaveLength(2)
      expect(check.deleted[0]?.restoredAt).toBeGreaterThan(check.deleted[0]?.deletedAt ?? 0)
      expect(check.deleted[1]?.restoredAt).toBeUndefined()
      expect(check.copies).toEqual([])
      expect(check.dom).toEqual([instanceId])
      expect(check.rows).toEqual([['done', instanceId, undefined, undefined, 'owner', undefined, undefined]])
      expect(check.tasksCount).toBe(1)
      expect(check.summary).toMatchObject({ ...summary, totalTasks: 1, completedTasks: 1, completionRate: 1 })
    }
    next = redeletedColdSession
  }

  const rawPut = next.app.vault.put.bind(next.app.vault)
  const writes = jest.spyOn(next.app.vault, 'put')
  const cancelled = await pickWorkInAddModal(next)
  cancelled.cancel.click()
  await next.settle()
  expect(writes).not.toHaveBeenCalled()
  expect((await next.read()).dom).not.toContain(base)

  writes.mockClear()
  jest.mocked(Notice).mockClear()
  const { modal, submit } = await pickWorkInAddModal(next)
  if (scheduled) {
    modal.querySelector('details')!.open = true
    const timeField = modal.querySelector<HTMLInputElement>('.task-creation-scheduled-time')!
    timeField.value = '11:12'
    timeField.dispatchEvent(new Event('input', { bubbles: true }))
    const reminderToggle = modal.querySelector<HTMLInputElement>('.task-creation-reminder-toggle')!
    reminderToggle.click()
    expect(reminderToggle.checked).toBe(true)
  }
  expect(writes).not.toHaveBeenCalled()

  if (kind.endsWith('write')) {
    const persisted = kind.endsWith('after write')
    let failures = 0
    writes.mockImplementation((p, value) => {
      if (p !== state) return rawPut(p, value)
      failures++
      if (persisted) rawPut(p, value)
      throw new Error('fixture: restore write')
    })
    submit.click()
    await next.settle()
    expect(failures).toBe(1)
    expect(modal.isConnected).toBe(true)
    const savedDeleted = next.current()?.deletedInstances ?? []
    expect(savedDeleted).toHaveLength(redelete ? 2 : 1)
    expect(savedDeleted.at(-1)?.restoredAt !== undefined).toBe(persisted)
    expect(next.current()?.duplicatedInstances ?? []).toEqual([])
    expect(jest.mocked(Notice).mock.calls.map(([message]) => message)).toEqual(['Failed to reuse task'])
    writes.mockImplementation(rawPut)
    next.app.wait(0.1)
  }

  submit.click()
  submit.click()
  await next.settle()
  expect(modal.isConnected).toBe(false)
  expect(
    jest
      .mocked(Notice)
      .mock.calls.filter(([message]) => typeof message === 'string' && /Restored|Reused|Duplicated/.test(message)),
  ).toHaveLength(1)
  expect(writes.mock.calls.every(([p]) => p.startsWith('TaskChute/Log/'))).toBe(true)

  const first = await next.read()
  await next.view.reloadTasksAndRestore()
  const again = await next.read()
  const cold = await open(next.close(), reopenMinutes + 5)
  const reopened = await cold.read()

  const expectedIdleId = scheduled ? first.copies[0]?.instanceId : base
  expect(expectedIdleId).toBeTruthy()
  const expectedDeletedCount = redelete ? 2 : 1

  for (const result of [first, again, reopened]) {
    expect(result.deleted).toHaveLength(expectedDeletedCount)
    expect(result.deleted[0]).toMatchObject(removed.deleted[0])
    if (scheduled) {
      expect(result.deleted[0]?.restoredAt).toBeUndefined()
      expect(result.copies).toEqual([
        expect.objectContaining({
          instanceId: expectedIdleId,
          originalPath: path,
          originalTaskId: 'tc-B',
          scheduledTime: '11:12',
          reminderTime: expect.stringMatching(/^\d{2}:\d{2}$/),
        }),
      ])
    } else {
      for (const entry of result.deleted) {
        expect(entry.restoredAt).toBeGreaterThan(entry.deletedAt ?? 0)
      }
      expect(result.copies).toEqual([])
    }
    expect(result.rows).toEqual(
      expect.arrayContaining([
        ['done', instanceId, undefined, undefined, 'owner', undefined, undefined],
        [
          'idle',
          expectedIdleId,
          'tc-B',
          path,
          undefined,
          scheduled ? '11:12' : undefined,
          scheduled ? result.copies[0]?.reminderTime : undefined,
        ],
      ]),
    )
    expect(result.dom.slice().sort()).toEqual([instanceId, expectedIdleId].sort())
    expect(result.summary).toMatchObject({ ...summary, totalTasks: 2, completionRate: 0.5 })
    expect(result.runs).toEqual([run])
    expect(result.timers).toEqual([])
    expect(result.note).toBe(note)
    expect(result.other).toBe('{}')
  }

  if (kind === 'legacy routine' || kind === 'renamed single') {
    const savedBeforeSecond = Array.from(cold.app.vault.files, ([p, f]): [string, string] => [p, f.text])
    const second = await pickWorkInAddModal(cold)
    second.submit.click()
    await cold.settle()
    await cold.view.reloadTasksAndRestore()
    const withCopy = await cold.read()
    cold.close()
    expect(withCopy.copies).toHaveLength(1)
    expect(withCopy.dom).toHaveLength(3)
    expect(withCopy.summary).toMatchObject({ ...summary, totalTasks: 3, completedTasks: 1, completionRate: 1 / 3 })

    const replacement = await open(
      savedBeforeSecond.map(([p, text]) => [p, p === path ? text.replace('tc-B', 'tc-C') : text]),
      reopenMinutes + 6,
    )
    const changed = await replacement.read()
    replacement.close()
    expect(changed.rows).toEqual([['done', instanceId, undefined, undefined, 'owner', undefined, undefined]])
    expect(changed.runs).toEqual([run])
    expect(changed.summary).toMatchObject(summary)
  } else {
    cold.close()
  }
})

test('Restore brings back the deleted task and keeps its deleted copy deleted', async () => {
  const seed = new Obsidian()
  seed.vault.note(path, { tags: ['task'], taskId: 'tc-B', target_date: day })
  const session = await open([
    [path, seed.vault.files.get(path)!.text],
    [other, '{}'],
    [log, JSON.stringify({ taskExecutions: {}, dailySummary: {} })],
  ])
  await session.read()
  openRowMenu(session, base)
  Array.from(document.querySelectorAll<HTMLElement>('.task-settings-tooltip .tooltip-item'))
    .find(e => e.textContent?.includes('Duplicate'))!
    .click()
  await session.settle()
  const withCopy = await session.read()
  expect(withCopy.dom).toHaveLength(2)
  const copy = withCopy.copies[0].instanceId
  const staleState = session.app.vault.files.get(state)!.text

  session.app.wait(1)
  await deleteRow(session, copy)
  await session.read()
  session.app.wait(1)
  await deleteRow(session)
  const removed = await session.read()
  expect(removed.dom).toEqual([])
  expect(removed.note).toBeUndefined()
  expect(removed.deleted).toEqual([
    expect.objectContaining({ taskId: 'tc-B', instanceId: copy, deletionType: 'temporary' }),
    expect.objectContaining({ taskId: 'tc-B', path, deletionType: 'permanent' }),
  ])

  session.app.wait(1)
  session.view.taskCreationController.showAddTaskModal()
  const modal = document.querySelector<HTMLElement>('.modal-container')!
  const name = modal.querySelector<HTMLInputElement>('input.form-input')!
  name.value = 'Work'
  name.dispatchEvent(new Event('input', { bubbles: true }))
  const banner = modal.querySelector<HTMLElement>('.task-restore-banner')!
  expect(banner.classList.contains('hidden')).toBe(false)
  banner.querySelector('button')!.click()
  await session.settle()
  expect(modal.isConnected).toBe(false)

  const restored = await session.read()
  const restoredState = session.app.vault.files.get(state)!.text
  const reopenedSession = await open(session.close(), 4)
  const reopened = await reopenedSession.read()
  for (const result of [restored, reopened]) {
    expect(result.dom).toEqual([base])
    expect(result.copies).toEqual([])
    const [copyDeletion, taskDeletion] = result.deleted
    expect(taskDeletion?.restoredAt).toBeGreaterThan(taskDeletion?.deletedAt ?? 0)
    expect(copyDeletion).toEqual(removed.deleted[0])
  }

  // A device that still lists the copy syncs its old day state, in either direction.
  const files = reopenedSession.close()
  for (const [mine, theirs] of [[restoredState, staleState], [staleState, restoredState]]) {
    const device = await open(files.map(([p, text]) => [p, p === state ? mine : text]), 5)
    await device.read()
    device.app.vault.put(state, theirs)
    device.view['scheduleExternalStateChangeProcessing'](
      state,
      device.app.plugin.dayStateService as DayStatePersistenceService,
    )
    await new Promise(resolve => setTimeout(resolve, 550))
    await device.settle()
    expect((await device.read()).dom).toEqual([base])
    device.close()
  }
})
