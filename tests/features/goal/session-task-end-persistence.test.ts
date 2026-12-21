import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { TFile } from 'obsidian'
import { CLI_EXIT_MARKER } from '@/features/ai-task/services/cliExit'
import { AiRequestHandler } from '@/features/ai-task/uri/AiRequestHandler'
import { createAiRequestHost } from '@/features/ai-task/uri/aiRequestHost'
import { RunningTasksService } from '@/features/core/services/RunningTasksService'
import { TaskExecutionService } from '@/features/core/services/TaskExecutionService'
import { TaskChuteView } from '@/features/core/views/TaskChuteView'
import { watchSessionTaskEnds } from '@/features/goal/sessionTaskEnd'
import { ExecutionLogService } from '@/features/log/services/ExecutionLogService'
import type { TaskChutePluginLike, TaskInstance } from '@/types'
import { harness, type Harness, VAULT } from './sessionTaskHarness'

jest.mock('obsidian', () => ({ ...jest.requireActual('obsidian'), FileSystemAdapter: class {} }))

const day = '2026-12-18'
const start = new Date(2026, 11, 18, 12).getTime()
const ended = start + 4000
const ledger = 'Log/running-task.json'
let session: Harness

afterEach(() => {
  session.manager.dispose()
  jest.useRealTimers()
})

function board(plugin: TaskChutePluginLike, row: TaskInstance) {
  const view = Object.create(TaskChuteView.prototype) as TaskChuteView
  Object.assign(view, {
    plugin, app: plugin.app, taskInstances: [row], currentDate: new Date(), aiStartGenerations: new WeakMap(),
    runningTasksService: new RunningTasksService(plugin), taskExecutionService: new TaskExecutionService(view),
    executionLogService: new ExecutionLogService(plugin), tv: (_key: string, fallback: string) => fallback,
    startGlobalTimer: jest.fn(), renderTaskList: jest.fn(), sortTaskInstancesByTimeOrder: jest.fn(), saveTaskOrders: jest.fn(),
    aiTaskObsidianLinkCoordinator: { handleSourceStopped: jest.fn() }, aiTaskLinkSync: { afterStopped: jest.fn() },
  })
  return view
}

async function setup(checkStatus = false) {
  jest.useFakeTimers({ now: start })
  session = harness({ cliExit: true })
  const { manager, plugin: base, start: terminal } = session
  const plugin = base as unknown as TaskChutePluginLike
  Object.assign(plugin.settings, { deviceId: 'device' })
  Object.assign(plugin.pathManager, { getLogDataPath: () => 'Log', ensureFolderExists: async () => undefined })
  const dir = fs.mkdtempSync(path.join(os.homedir(), 'vault-'))
  const disk = path.join(dir, 'running-task.json')
  const log = path.join(dir, 'execution.jsonl')
  const file = await base.app.vault.create('Tasks/A.md', '---\ntaskId: tc-task-A\nai_task: true\n---\n')
  const row: TaskInstance = {
    instanceId: 'iA', state: 'idle', slotKey: 'none',
    task: { file, path: file.path, name: 'A', taskId: 'tc-task-A', frontmatter: { ai_task: true }, isRoutine: false },
  }
  const note = Object.assign(new TFile(), { path: ledger })
  session.files.set(ledger, { file: note, content: '' })
  const readNote = base.app.vault.read
  base.app.vault.read = async (entry) => entry === note ? fs.readFileSync(disk, 'utf8') : readNote(entry)
  const writes: string[][] = []
  let failDelete = false
  Object.assign(base.app.vault.adapter, {
    exists: async (key: string) => key === ledger && fs.existsSync(disk),
    read: async (key: string) => key === ledger ? fs.readFileSync(disk, 'utf8') : '',
    write: async (key: string, data: string) => {
      if (key !== ledger) return
      if (failDelete) {
        failDelete = false
        throw new Error('temporary deletion failure')
      }
      fs.writeFileSync(disk, data)
      writes.push(JSON.parse(data).map((r: TaskInstance) => r.instanceId))
    },
    append: async (_key: string, data: string) => fs.appendFileSync(log, data),
  })
  const read = () => new RunningTasksService(plugin).loadAll()
  const logs = () => fs.readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line).payload as unknown)
  const owner = board(plugin, row)
  const views = { getViews: () => [owner], createBackgroundView: async () => null }
  const prepare = () => manager.prepareSessionRun(file, {
    host: 'claude', mode: 'brainstorm', effort: 'automatic', modelId: '', session: { cwd: VAULT, prompt: 'Plan' },
  })
  const prepared = await prepare()
  expect(await owner.taskExecutionService.startInstance(row)).toBe(true)
  const run = await manager.startPreparedRun(prepared, { instanceId: row.instanceId, timerStartedAt: start })
  watchSessionTaskEnds({ app: plugin.app, pathManager: plugin.pathManager, aiTaskManager: manager, taskChuteViews: views })
  const host = createAiRequestHost(plugin, views)
  const handler = new AiRequestHandler({ ...host, unavailableReason: () => null })
  if (checkStatus) {
    expect(await handler.handle({ op: 'ai-status', requestId: 'status' })).toMatchObject({
      runs: [{ runId: run.id, status: 'running' }], timers: [{ instanceId: 'iA' }],
    })
  }
  const stopRequest = jest.spyOn(manager, 'requestStopForTask')
  const stopA = async () => {
    const reply = await handler.handle({
      op: 'stop-run-timer', requestId: 'stop', taskId: 'tc-task-A', runId: run.id,
      instanceId: 'iA', timerStartedAt: new Date(start).toISOString(),
    })
    expect(stopRequest).not.toHaveBeenCalled()
    return reply
  }
  const retire = owner.stopTaskTimersForRequest.bind(owner)
  const stop = jest.spyOn(owner, 'stopTaskTimersForRequest')
  let logged!: () => void
  let resume!: () => void
  const logging = new Promise<void>(resolve => { logged = resolve })
  const paused = new Promise<void>(resolve => { resume = resolve })
  const save = owner.executionLogService.saveTaskLog.bind(owner.executionLogService)
  jest.spyOn(owner.executionLogService, 'saveTaskLog').mockImplementationOnce(async (...args) => {
    logged()
    await paused
    await save(...args)
  })
  const exit = async ({ failOnce = false, beforeRetire, terminalExit = false }: {
    failOnce?: boolean; beforeRetire?: () => Promise<void>; terminalExit?: boolean
  } = {}) => {
    if (beforeRetire) stop.mockImplementationOnce(async (...args) => {
      await beforeRetire()
      await retire(...args)
    })
    failDelete = failOnce
    jest.setSystemTime(ended)
    const exitFile = terminal.mock.calls[0][0].envPatch?.TASKCHUTE_AI_CLI_EXIT_FILE
    if (!exitFile) throw new Error('Missing CLI exit file')
    if (terminalExit) {
      session.exit(0, { status: 'succeeded', exitCode: 0, signal: null })
    } else {
      session.cliExitFiles.set(exitFile, `0 ${ended / 1000}\n`)
      session.print(0, CLI_EXIT_MARKER)
    }
    await logging
  }
  const finish = async (restarted = false) => {
    resume()
    await stop.mock.results[0].value
    if (!restarted) {
      expect(row.state).toBe('done')
      expect(row.stopTime?.getTime()).toBe(ended)
    }
    expect(logs()).toEqual([expect.objectContaining({ instanceId: 'iA', stopTime: '12:00:04', durationSec: 4 })])
    expect(stopRequest).not.toHaveBeenCalled()
    for (const result of terminal.mock.results) expect(result.value.stop).not.toHaveBeenCalled()
  }
  return { owner, row, plugin, manager, prepare, read, exit, finish, writes, disk, stopA }
}

test.each([false, true])('a natural exit removes its timer once (transient delete failure: %s)', async (failOnce) => {
  const h = await setup()
  await h.exit({ failOnce })
  await h.finish()
  expect(await h.read()).toEqual([])
})

test.each(['new row', 'same row', 'different task', 'stop-run-timer reply', 'terminal exit'])('afterExitB starts in another view while A logs (%s)', async (kind) => {
  const h = await setup(true)
  let reply
  await h.exit({
    beforeRetire: async () => { reply = await h.stopA() },
    terminalExit: kind === 'terminal exit',
  })
  expect(await h.read()).toEqual([])
  jest.setSystemTime(ended + 900)
  const task = kind === 'different task'
    ? { ...h.row.task, file: null, path: 'Tasks/B.md', name: 'B', taskId: 'tc-task-B', frontmatter: {} }
    : h.row.task
  const next: TaskInstance = { task, state: 'idle', slotKey: 'none', instanceId: kind === 'same row' ? 'iA' : 'iB' }
  const other = board(h.plugin, next)
  const prepared = kind === 'different task' ? undefined : await h.prepare()
  expect(await other.taskExecutionService.startInstance(next)).toBe(true)
  const run = prepared && await h.manager.startPreparedRun(prepared, {
    instanceId: next.instanceId, timerStartedAt: next.startTime?.getTime(),
  })
  const saved = await h.read()
  expect(saved).toMatchObject([{ instanceId: next.instanceId, taskPath: task.path, startTime: new Date(ended + 900).toISOString() }])
  await h.finish()
  if (run) expect(run.status).toBe('running')
  expect(next.state).toBe('running')
  if (kind === 'stop-run-timer reply') expect(reply).toMatchObject({ ok: false, reason: 'run_replaced' })
  expect(await h.read()).toEqual(saved)
  expect(h.writes).toEqual([['iA'], [], [next.instanceId]])
})

test.each(['saved timer', 'stop-run-timer reply'])('beforeRetire preserves the unregistered start (%s)', async (check) => {
  const h = await setup(true)
  const next = { ...h.row, instanceId: 'iB', startTime: new Date(ended + 900) }
  const before = await h.read()
  let saved = before
  await h.exit({ beforeRetire: async () => {
    jest.setSystemTime(ended + 900)
    await new RunningTasksService(h.plugin).save([next], day, 'upsert')
    saved = await h.read()
  } })
  expect(saved).toMatchObject([before[0], { instanceId: 'iB', startTime: next.startTime.toISOString() }])
  expect(h.manager.getActiveRunForTask(next.task.path)).toBeUndefined()
  await h.finish()
  const answer = await h.stopA()
  if (check === 'stop-run-timer reply') expect(answer).toMatchObject({ ok: false, reason: 'run_replaced' })
  expect(await h.read()).toEqual([saved[1]])
  expect(h.writes).toEqual([['iA'], ['iA', 'iB'], ['iB']])
})

test('stop-run-timer reports not_running after the only timer ended', async () => {
  const h = await setup(true)
  await h.exit()
  await h.finish()
  expect(await h.read()).toEqual([])
  expect(await h.stopA()).toMatchObject({ ok: true, reason: 'not_running', timers: [] })
})

test('the same instance can restart in another view before A deletes its record', async () => {
  const h = await setup()
  const remove = h.owner.removeRunningTaskRecord.bind(h.owner)
  const restarted: TaskInstance = { ...h.row, state: 'idle', startTime: undefined }
  const other = board(h.plugin, restarted)
  jest.spyOn(h.owner, 'removeRunningTaskRecord').mockImplementationOnce(async params => {
    jest.setSystemTime(ended + 900)
    await other.taskExecutionService.startInstance(restarted)
    await remove(params)
  })
  await h.exit()
  await h.finish()
  expect(await h.read()).toMatchObject([{ instanceId: 'iA', startTime: new Date(ended + 900).toISOString() }])
})

test('the retry reads a restart queued during the failed write and logs only the old interval', async () => {
  const h = await setup()
  let restarted: Promise<boolean> | undefined
  jest.spyOn(h.plugin.app.vault.adapter, 'write').mockImplementationOnce(async () => {
    jest.setSystemTime(ended + 900)
    h.row.stopTime = undefined
    restarted = h.owner.taskExecutionService.startInstance(h.row)
    throw new Error('temporary deletion failure')
  })
  await h.exit()
  expect(await restarted).toBe(true)
  await h.finish(true)
  expect(h.row.state).toBe('running')
  expect(h.row.stopTime).toBeUndefined()
  expect(await h.read()).toMatchObject([{ instanceId: 'iA', startTime: new Date(ended + 900).toISOString() }])
})

test.each([false, true])('a restored timer without an id logs once and preserves siblings (disk unavailable: %s)', async (unavailable) => {
  const h = await setup()
  const [first] = await h.read()
  const legacy = { ...first, instanceId: undefined }
  const later = { ...legacy, startTime: new Date(ended + 900).toISOString() }
  const other = { ...first, date: '2026-12-17', taskPath: 'Tasks/C.md', instanceId: 'iC', taskId: 'tc-task-C' }
  fs.writeFileSync(h.disk, JSON.stringify([legacy, other]))
  h.row.state = 'idle'
  await h.owner.runningTasksService.restoreForDate({
    dateString: day, instances: [h.row], deletedPaths: [], hiddenRoutines: [], deletedInstances: [],
    findTaskByPath: () => h.row.task, generateInstanceId: () => 'restored',
  })
  expect(h.row.state).toBe('running')
  fs.writeFileSync(h.disk, JSON.stringify([legacy, later, other]))
  if (unavailable) {
    const adapter = h.plugin.app.vault.adapter
    const write = adapter.write.bind(adapter)
    jest.spyOn(adapter, 'write').mockImplementation(async (key, data) => {
      if (key === ledger) throw new Error('timer file unavailable')
      await write(key, data)
    })
  }
  await h.exit()
  await h.finish()
  expect(await h.read()).toEqual(unavailable ? [legacy, later, other] : [later, other])
})
