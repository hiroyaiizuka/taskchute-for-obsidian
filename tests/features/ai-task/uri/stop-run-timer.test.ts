import { TFile } from 'obsidian'
import { AiRequestHandler } from '@/features/ai-task/uri/AiRequestHandler'
import { createAiRequestHost } from '@/features/ai-task/uri/aiRequestHost'
import { TaskChuteView } from '@/features/core/views/TaskChuteView'
import { RunningTasksService, taskFromRunningRecord } from '@/features/core/services/RunningTasksService'
import { TaskExecutionService } from '@/features/core/services/TaskExecutionService'
import { ExecutionLogService } from '@/features/log/services/ExecutionLogService'
import type { TaskChutePluginLike, TaskInstance } from '@/types'
import { Device, TASK_ID, taskFile } from '../aiRunTurnsHarness'

const path = 'TaskChute/Task/Report.md'
const storage = 'Logs/running-task.json'
const note = { ai_task: true, taskId: TASK_ID }
const timer = {
  taskPath: path, taskTitle: 'Report', taskId: TASK_ID, date: '2026-12-16',
  instanceId: 'row', startTime: '2026-12-16T00:00:00.000Z',
}
const later = { ...timer, startTime: '2026-12-16T00:01:00.000Z' }

async function setup(visible = true) {
  const device = new Device(Date.parse(timer.startTime) + 100)
  device.frontmatter.set(path, note)
  const window = device.openWindow()
  const { manager } = window
  const options = { mode: 'headless' as const, instanceId: timer.instanceId, timerStartedAt: Date.parse(timer.startTime) }
  const run = await manager.startRun(taskFile(path), options)
  const files = new Map([[storage, JSON.stringify([timer])]])
  const adapter = {
    exists: async (key: string) => files.has(key),
    read: async (key: string) => files.get(key) ?? '',
    write: async (key: string, value: string) => { files.set(key, value) },
    append: jest.fn(async (key: string, value: string) => { files.set(key, (files.get(key) ?? '') + value) }),
    list: async () => ({ files: [], folders: [] }),
  }
  const app = device.taskNotes()
  Object.assign(app.vault, {
    adapter,
    getAbstractFileByPath: (key: string) => files.has(key)
      ? Object.assign(new TFile(), { path: key })
      : device.taskNotes().vault.getAbstractFileByPath(key),
    read: async (file: TFile) => files.get(file.path) ?? '---\nai_task: true\ntaskId: tc-task-1\n---\n',
  })
  const plugin = {
    aiTaskManager: manager, app, settings: { deviceId: 'test-device' },
    pathManager: {
      getTaskFolderPath: () => 'TaskChute/Task', getLogDataPath: () => 'Logs',
      ensureFolderExists: async () => undefined,
    },
  } as unknown as TaskChutePluginLike
  const service = new RunningTasksService(plugin)
  const row: TaskInstance = {
    task: taskFromRunningRecord(timer), instanceId: timer.instanceId, slotKey: 'none',
    state: 'running', startTime: new Date(timer.startTime),
  }
  const linked = jest.fn()
  const reload = jest.fn(async () => undefined)
  const view = Object.create(TaskChuteView.prototype) as TaskChuteView
  Object.assign(view, {
    app, plugin, taskInstances: [row], currentDate: row.startTime, aiStartGenerations: new WeakMap(),
    runningTasksService: service, taskExecutionService: new TaskExecutionService(view),
    executionLogService: new ExecutionLogService(plugin), tv: (_key: string, fallback: string) => fallback,
    renderTaskList: jest.fn(), sortTaskInstancesByTimeOrder: jest.fn(), saveTaskOrders: jest.fn(),
    aiTaskObsidianLinkCoordinator: { handleSourceStopped: linked }, aiTaskLinkSync: { afterStopped: jest.fn() },
    reloadTasksAndRestore: reload,
  })
  const host = createAiRequestHost(plugin, {
    getViews: () => visible ? [view] : [],
    createBackgroundView: async () => ({ view, close: jest.fn() }),
  })
  const handler = new AiRequestHandler({ ...host, unavailableReason: () => null })
  const request = {
    op: 'stop-run-timer', requestId: 'request', taskId: TASK_ID, runId: run.id,
    instanceId: timer.instanceId, timerStartedAt: timer.startTime,
  }
  const ask = (params: Record<string, string | undefined> = {}) => handler.handle({ ...request, ...params })
  const legacy = () => handler.handle({ op: 'stop-timer', requestId: 'old', taskId: TASK_ID, runId: run.id })
  const logs = () => [...files].filter(([key]) => key.endsWith('.jsonl')).flatMap(([, text]) =>
    text.trim().split('\n').filter(Boolean).map((line) => (JSON.parse(line) as { payload: unknown }).payload))
  const save = (...records: typeof timer[]) => files.set(storage, JSON.stringify(records))
  const read = () => new RunningTasksService(plugin).loadAll()
  const reserve = jest.spyOn(manager, 'requestStopForTask')
  return { window, run, row, ask, legacy, save, read, logs, reload, reserve, adapter, linked, device, view }
}

afterEach(() => { jest.restoreAllMocks() })

test('legacy stop-timer with runId never kills the next turn or completes its row', async () => {
  const h = await setup()
  await h.window.finish()
  const next = await h.window.followUp(h.run, 'Next')
  const result = await h.legacy()
  expect(next.killed).toEqual([])
  expect(h.reserve).not.toHaveBeenCalled()
  expect(await h.read()).toEqual([timer])
  expect(h.logs()).toEqual([])
  expect(result).toMatchObject({ ok: false, reason: 'run_replaced' })
})

test('a matching stop completes only the specified timer and preserves another same-day write', async () => {
  const h = await setup()
  const other = { ...timer, instanceId: 'other', taskId: 'tc-other', taskPath: 'TaskChute/Task/Other.md' }
  h.save(timer, other)
  const result = await h.ask()
  expect(h.window.last.killed).toEqual(['SIGTERM'])
  expect(h.reserve).not.toHaveBeenCalled()
  expect(h.row.state).toBe('done')
  expect(h.linked).toHaveBeenCalledTimes(1)
  expect(await h.read()).toEqual([other])
  expect(h.logs()).toEqual([expect.objectContaining({ instanceId: timer.instanceId, taskPath: path, stopTime: expect.any(String) })])
  expect(result).toMatchObject({
    schemaVersion: 1, requestId: 'request', op: 'stop-run-timer', ok: true, task: { taskId: TASK_ID },
    runs: [{ runId: h.run.id, status: 'stopping' }], timers: [{ instanceId: timer.instanceId, startedAt: timer.startTime }],
  })
})

test('a background view finds the same row restarted before it is ready', async () => {
  const h = await setup(false)
  h.reload.mockImplementationOnce(async () => {
    h.row.startTime = new Date(later.startTime)
    h.save(later)
  })
  expect(await h.ask()).toMatchObject({ ok: false, reason: 'run_replaced' })
  expect(await h.read()).toEqual([later])
  expect(h.logs()).toEqual([])
  expect(h.row.state).toBe('running')
  expect(h.window.last.killed).toEqual([])
})

test('a blank runId never selects every timer of the note', async () => {
  const h = await setup()
  expect(await h.ask({ op: 'stop-timer', runId: '' })).toMatchObject({ ok: false, reason: 'invalid_params' })
  expect(h.window.last.killed).toEqual([])
  expect(await h.read()).toEqual([timer])
})

test('legacy stop preserves a timer started off screen while the completion is logged', async () => {
  const h = await setup()
  const append = h.adapter.append.getMockImplementation()!
  h.adapter.append.mockImplementationOnce(async (key, value) => {
    h.save(later)
    await append(key, value)
  })
  const result = await h.legacy()
  expect(h.adapter.append).toHaveBeenCalled()
  expect(await h.read()).toEqual([later])
  expect(h.reserve).not.toHaveBeenCalled()
  expect(result).toMatchObject({ ok: false, reason: 'run_replaced' })
})
