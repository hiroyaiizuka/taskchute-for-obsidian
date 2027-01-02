import { ThreadMarkStore } from '@/features/coordinator/threadMarks'
import type { AiRunRecord } from '@/features/ai-task/types'
import type { PreparedAiRun } from '@/features/ai-task/services/AiTaskManager'
import { TaskChuteView } from '@/features/core/views/TaskChuteView'
import { TaskExecutionService, calculateCrossDayDuration } from '@/features/core/services/TaskExecutionService'
import { HeatmapService } from '@/features/log/services/HeatmapService'
import type { TaskChutePluginLike, TaskInstance } from '@/types'
import { BotVault } from '@tests/features/bot/botVault'

const id = 'ai-run-1798700000000-1-001bcdef'
const other = 'ai-run-1798700001000-2-001bcdef'
const start = new Date(2026, 11, 31, 23, 55, 0, 200)
const end = new Date(2027, 0, 1, 0, 5, 0, 100)
const project = 'Projects/Lesson.md'

function setup() {
  const vault = new BotVault()
  const file = vault.add('Tasks/Lesson.md', '')
  const row: TaskInstance = {
    date: '2026-12-31', state: 'running', startTime: start, instanceId: 'lesson', slotKey: 'none',
    task: { taskId: 'lesson-id', path: file.path, name: 'Lesson', file, frontmatter: {} },
  }
  const run: AiRunRecord = {
    id, instanceId: row.instanceId, taskId: row.task.taskId, taskPath: file.path, taskName: 'Lesson',
    host: 'claude', sessionId: 'private-session', status: 'running', mode: 'chat', startedAt: +start + 1000,
    origin: { project, task: file.path }, events: [{ kind: 'user-text', text: 'private message' }],
  }
  const runs = [run]
  const thread = { ...run.origin, id, host: run.host, sessionId: run.sessionId, startedAt: run.startedAt }
  const manager = { getRuns: () => runs, startPreparedRun: jest.fn(async () => run),
    getChatThreads: () => ({ find: () => thread }) }
  const plugin = { app: vault.app, pathManager: vault.paths, aiTaskManager: manager } as unknown as TaskChutePluginLike
  const remove = jest.fn(async (): Promise<number | void> => 1)
  const log = jest.fn(async () => undefined)
  const updateTimer = jest.fn(async () => undefined)
  const view = Object.create(TaskChuteView.prototype) as TaskChuteView
  Object.assign(view, {
    app: Object.assign(vault.app, { workspace: { getMostRecentLeaf: () => null } }), plugin,
    getCurrentDateString: () => row.date, getViewDate: () => start, getCurrentInstance: () => null,
    getInstanceDisplayTitle: () => 'Lesson', renderTaskList: jest.fn(), sortTaskInstancesByTimeOrder: jest.fn(),
    saveTaskOrders: jest.fn(), tv: (_: string, fallback: string) => fallback, calculateCrossDayDuration,
    removeRunningTaskRecord: remove, executionLogService: { saveTaskLog: log }, runningTasksService: { updateTimer },
  })
  const service = new TaskExecutionService(view)
  const store = () => new ThreadMarkStore(vault.app.vault, () => 'TaskChute/AI/Chats', vault.paths.ensureFolderExists)
  const read = () => store().read(id)
  const dispatch = (resumeSessionId?: string) =>
    view['startAiRunWithManager'](row, plugin.aiTaskManager!, {}, { resumeSessionId } as PreparedAiRun)
  return { vault, row, run, runs, thread, manager, remove, log, updateTimer, view, service, read, store, dispatch }
}

beforeEach(() => {
  jest.spyOn(HeatmapService.prototype, 'updateDailyStats').mockResolvedValue(null)
})
afterEach(() => {
  jest.restoreAllMocks()
  jest.useRealTimers()
})

test.each(['today', 'chat'])('%s stops the timed row once and leaves a completion after reopening the store', async source => {
  jest.useFakeTimers({ now: end })
  const { row, run, manager, service, view, log, remove, dispatch, read } = setup()
  const timer = { date: row.date, taskPath: row.task.path, instanceId: row.instanceId, startTime: start.toISOString() }
  Object.assign(manager, { getActiveRunForTask: () => run, requestStopForTask: jest.fn() })
  Object.assign(view, {
    aiStartGenerations: new WeakMap(), taskInstances: [row], taskExecutionService: service,
    aiTaskObsidianLinkCoordinator: { handleSourceStopped: jest.fn() }, aiTaskLinkSync: { afterStopped: jest.fn() },
    runningTasksService: { loadAll: async () => row.state === 'running' ? [timer] : [] },
  })
  await dispatch()
  if (source === 'today') await view.stopInstance(row)
  else await view.stopTaskOfRun(run)
  expect(row.state).toBe('done')
  expect(remove).toHaveBeenCalledTimes(1)
  expect(log).toHaveBeenCalledTimes(1)
  expect(await read()).toEqual({ completedAt: +end })
})

test('a confirmed overnight stop leaves only the original chat and its first completion after reload', async () => {
  const { vault, row, run, service, log, dispatch, read } = setup()
  await dispatch()
  run.turns = { runId: other, earlierRunIds: [id], startedAt: +start + 3000 }
  expect(await service.stopInstance({ ...row }, end)).toBe(true)
  expect(log).toHaveBeenCalledTimes(1)
  expect(await read()).toEqual({ completedAt: +end })
  expect(JSON.parse(vault.text(vault.only('TaskChute/AI')))).toEqual({ version: 1, chatId: id, completedAt: +end })
})

test('an unconfirmed stop writes nothing and the same timer can still finish', async () => {
  const { row, service, remove, log, dispatch, read } = setup()
  await dispatch()
  remove.mockResolvedValueOnce(0)
  expect(await service.stopInstance(row, end)).toBe(false)
  expect(await read()).toEqual({})
  expect(log).not.toHaveBeenCalled()
  expect(await service.stopInstance(row, end)).toBe(true)
  expect(await read()).toEqual({ completedAt: +end })
})

test.each([undefined, 2])('requires one confirmed removal, even if the task transitions to done (%s)', async count => {
  const { row, service, remove, dispatch, read } = setup()
  await dispatch()
  remove.mockResolvedValueOnce(count)
  expect(await service.stopInstance(row, end)).toBe(true)
  expect(await read()).toEqual({})
})

test('failure to save a mark cannot undo the stop or repeat the log', async () => {
  const { vault, row, service, log, dispatch, read } = setup()
  await dispatch()
  const write = jest.spyOn(vault.app.vault, 'create').mockRejectedValueOnce(new Error('disk full'))
  expect(await service.stopInstance(row, end)).toBe(true)
  expect(write).toHaveBeenCalledTimes(1)
  expect(log).toHaveBeenCalledTimes(1)
  expect(row.state).toBe('done')
  expect(await read()).toEqual({})
})

test('completion is written once, even when a pin races it and the chat is later reopened and resolved', async () => {
  const { row, service, store, dispatch, read } = setup()
  await dispatch()
  await Promise.all([service.stopInstance(row, end), store().setPinned(id, +start)])
  await store().reopenAfterSend(id, +end + 1, { kind: 'task', completedAt: +end })
  await store().complete(id, +end + 2)
  expect(await read()).toEqual({ pinnedAt: +start, completedAt: +end, reopenedAt: +end + 1 })
  await store().close(id, +end + 3)
  await store().setPinned(id, null)
  expect(await read()).toEqual({ completedAt: +end, reopenedAt: +end + 1, closedAt: +end + 3 })
})

test('corrupt completion stays unreadable and is never overwritten', async () => {
  const { vault, store, read } = setup()
  const path = `TaskChute/AI/Chats/marks/${id}.json`
  const text = JSON.stringify({ version: 1, chatId: id, completedAt: 'yesterday' })
  vault.add(path, text)
  await expect(read()).rejects.toThrow()
  await expect(store().complete(id, +end)).rejects.toThrow()
  expect(vault.text(path)).toBe(text)
})

test.each<Partial<TaskInstance>>([
  { instanceId: 'duplicate' }, { date: '2027-01-01' }, { startTime: new Date(+start + 400) },
])('a different occurrence cannot close the chat %j', async change => {
  const { row, service, dispatch, read } = setup()
  await dispatch()
  await service.stopInstance({ ...row, ...change }, end)
  expect(await read()).toEqual({})
  await service.stopInstance(row, end)
  expect(await read()).toEqual({ completedAt: +end })
})

test('a changed timer during dispatch never becomes the timer of the pending chat', async () => {
  const { row, service, dispatch, read } = setup()
  const pending = dispatch()
  row.startTime = new Date(+start + 400)
  await pending
  await service.stopInstance(row, end)
  expect(await read()).toEqual({})
})

test('only a saved start edit moves the binding, and reset drops it even for the exact same start', async () => {
  const { row, service, view, updateTimer, dispatch, read } = setup()
  await dispatch()
  const edited = { ...row, startTime: new Date(+start - 60000) }
  updateTimer.mockRejectedValueOnce(new Error('not saved'))
  await expect(view.saveRunningTasksState(edited, row)).rejects.toThrow('not saved')
  await service.stopInstance({ ...edited }, end)
  expect(await read()).toEqual({})
  await view.saveRunningTasksState(edited, row)
  await service.stopInstance(row, end)
  expect(await read()).toEqual({})
  await service.stopInstance(edited, end)
  expect(await read()).toEqual({ completedAt: +end })

  const reset = setup()
  await reset.dispatch()
  await reset.view.saveRunningTasksState(undefined, reset.row)
  await reset.service.stopInstance(reset.row, end)
  expect(await reset.read()).toEqual({})
})

test('a rename follows the exact file, even if another note now has the original name', async () => {
  const { vault, row, run, service, thread, dispatch, read } = setup()
  await dispatch()
  const path = 'Archive/Lesson.md'
  vault.rename(row.task.path, path)
  vault.add(row.task.path, '')
  row.task.path = run.taskPath = run.origin!.task = thread.task = path
  await service.stopInstance({ ...row, task: { ...row.task, file: null } }, end)
  vault.rename(path, 'After.md')
  expect(await read()).toEqual({ completedAt: +end })
})

test.each(['replacement', 'takeover', 'different chat', 'different project', 'resumed', 'unknown start', 'same second'])(
  'no unverified completion for %s', async reason => {
    const { vault, row, run, runs, thread, service, dispatch, read } = setup()
    if (reason !== 'unknown start') await dispatch(reason === 'resumed' ? run.sessionId : undefined)
    if (reason === 'replacement') {
      await vault.app.fileManager.trashFile(row.task.file!)
      row.task.file = vault.add(row.task.path, '')
    }
    if (reason === 'takeover') runs.push({ ...run, id: other, startedAt: run.startedAt + 1 })
    if (reason === 'different chat') thread.id = other
    if (reason === 'different project') thread.project = 'Other/Lesson.md'
    await service.stopInstance(row, reason === 'same second' ? new Date(run.startedAt + 1) : end)
    expect(await read()).toEqual({})
    expect([...vault.texts.keys()]).toEqual([row.task.path])
  },
)
