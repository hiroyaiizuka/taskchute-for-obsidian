/** obsidian://taskchute requests by taskId for a copied or a renamed note, answered from a real AiTaskManager (LEV-562). */

import { AiRequestHandler, type AiRequestRunningTimer } from '@/features/ai-task/uri/AiRequestHandler'
import { isOwnedByTaskNote } from '@/features/ai-task/services/taskRunOwner'
import type { AiRunRecord } from '@/features/ai-task/types'
import { Device, flush, TASK_ID, taskFile, type Window } from '../aiRunTurnsHarness'

const ORIGINAL = 'TaskChute/Task/Report.md'
const COPY = 'TaskChute/Task/Report copy.md'
const RENAMED = 'TaskChute/Task/Renamed.md'
const AI_NOTE = { ai_task: true, taskId: TASK_ID }

describe('a request by taskId', () => {
  let device: Device
  let window: Window
  let timers: AiRequestRunningTimer[]
  const startAiTask = jest.fn(async () => 'started' as const)

  beforeEach(() => {
    device = new Device()
    device.frontmatter.set(ORIGINAL, AI_NOTE)
    window = device.openWindow()
    timers = []
    startAiTask.mockClear()
  })

  afterEach(() => {
    jest.restoreAllMocks()
  })

  const note = (path: string) => {
    const frontmatter = device.frontmatter.get(path)
    return frontmatter
      ? { taskId: (frontmatter.taskId as string | undefined) ?? null, path, name: path, isAiTask: true }
      : null
  }

  function ask(op: string) {
    const handler = new AiRequestHandler({
      unavailableReason: () => null,
      getManager: () => window.manager,
      findTask: (taskId) =>
        [...device.frontmatter.keys()].map(note).find((task) => task?.taskId === taskId) ?? null,
      taskAtPath: note,
      isRunOfTask: (run, taskPath) => isOwnedByTaskNote(device.taskNotes(), 'TaskChute/Task', run, taskPath),
      loadRunningTimers: async () => timers,
      startAiTask,
      reconcileInterruptedRuns: async () => undefined,
      stopTaskTimers: async (taskPath) => {
        timers = []
        window.manager.requestStopForTask(taskPath, { evenIfRenamed: true })
        return 'done'
      },
      closeRunTabs: (ids) => ids.forEach((id) => window.manager.releaseRun(id)),
    })
    return handler.handle({ requestId: 'req-1', op, taskId: TASK_ID })
  }

  const start = () => window.manager.startRun(taskFile(ORIGINAL), { mode: 'headless' })

  const rename = () => {
    device.frontmatter.delete(ORIGINAL)
    device.frontmatter.set(RENAMED, AI_NOTE)
  }

  const runIds = (record: AiRunRecord, status: string) => [
    expect.objectContaining({ runId: record.id, taskId: TASK_ID, taskPath: ORIGINAL, status }),
  ]

  test('start-ai names the run of the other note that has the taskId, and starts nothing', async () => {
    const record = await start()
    device.frontmatter = new Map([
      [COPY, AI_NOTE],
      [ORIGINAL, AI_NOTE],
    ])

    expect(await ask('start-ai')).toMatchObject({
      ok: true,
      reason: 'already_running',
      task: { path: COPY },
      runs: runIds(record, 'running'),
    })
    expect(startAiTask).not.toHaveBeenCalled()
  })

  test('start-ai starts again once that run has ended', async () => {
    await window.firstTurn({}, ORIGINAL)
    device.frontmatter = new Map([
      [COPY, AI_NOTE],
      [ORIGINAL, AI_NOTE],
    ])

    expect(await ask('start-ai')).toMatchObject({ ok: true, task: { path: COPY } })
    expect(startAiTask).toHaveBeenCalledTimes(1)
  })

  test('start-ai finds the run of the note renamed since', async () => {
    const record = await start()
    rename()

    expect(await ask('start-ai')).toMatchObject({
      reason: 'already_running',
      task: { path: RENAMED },
      runs: runIds(record, 'running'),
    })
  })

  test('ai-status and stop-ai find the run of the note renamed since', async () => {
    const record = await start()
    rename()

    const stopRun = jest.spyOn(window.manager, 'stopRun')

    expect(await ask('ai-status')).toMatchObject({ runs: runIds(record, 'running') })
    expect(await ask('stop-ai')).toMatchObject({ ok: true, runs: runIds(record, 'stopping') })
    expect(window.last.killed).toEqual(['SIGTERM'])
    expect(stopRun).toHaveBeenCalledTimes(1)
  })

  test('stop-ai stops the run of the renamed note also in a manager kept from 3.1.6', async () => {
    const record = await start()
    rename()
    const { manager } = window
    jest.spyOn(manager, 'requestStopForTask').mockImplementation(((taskPath: string) => {
      const active = manager.getActiveRunForTask(taskPath)
      if (active) manager.stopRun(active.id)
    }) as unknown as typeof manager.requestStopForTask)

    expect(await ask('stop-ai')).toMatchObject({ ok: true, runs: runIds(record, 'stopping') })
    expect(window.last.killed).toEqual(['SIGTERM'])
  })

  test('the copy does not answer for the run until the renamed note is read', async () => {
    const record = await start()
    rename()
    device.frontmatter.set(RENAMED, null)
    device.frontmatter.set(COPY, AI_NOTE)

    expect(await ask('stop-ai')).toMatchObject({ reason: 'not_running', task: { path: COPY }, runs: [] })
    expect(record.status).toBe('running')
  })

  test('stop-ai stops a start still on its way when the note is renamed', async () => {
    const starting = start()
    rename()

    const answer = await ask('stop-ai')

    expect(answer).toMatchObject({ ok: true, runs: [] })
    expect(answer).not.toHaveProperty('reason')
    expect((await starting).status).toBe('stopping')
  })

  test('stop-timer names the run it stopped, the note renamed since', async () => {
    const record = await start()
    rename()
    timers = [{ date: '2026-12-16', taskPath: RENAMED, taskTitle: 'Report', taskId: TASK_ID, startTime: '' }]

    expect(await ask('stop-timer')).toMatchObject({ ok: true, runs: runIds(record, 'stopping') })
  })

  test('close-ai-tabs closes the finished tab of the note renamed since', async () => {
    const record = await window.firstTurn({}, ORIGINAL)
    rename()
    await flush()

    expect(await ask('close-ai-tabs')).toMatchObject({ ok: true, runs: runIds(record, 'succeeded') })
    expect(window.manager.getRun(record.id)).toBeUndefined()
  })

  test('two notes left with the taskId: neither answers for the run', async () => {
    const record = await start()
    rename()
    device.frontmatter.set(COPY, AI_NOTE)

    expect(await ask('stop-ai')).toMatchObject({ ok: true, reason: 'not_running', runs: [] })
    expect(await ask('ai-status')).toMatchObject({ runs: [] })
    expect(record.status).toBe('running')
  })

  test('the copy does not answer for the run of the original', async () => {
    const record = await start()
    device.frontmatter = new Map([
      [COPY, AI_NOTE],
      [ORIGINAL, AI_NOTE],
    ])

    expect(await ask('stop-ai')).toMatchObject({ reason: 'not_running', task: { path: COPY }, runs: [] })
    expect(record.status).toBe('running')
  })
})
