const { createPluginStub, seedVaultFile } = require('@tests/execution/logTestUtils')
const { TaskExecutionService, calculateCrossDayDuration } = require('@/features/core/services/TaskExecutionService')
const { TaskChuteView } = require('@/features/core/views/TaskChuteView')
const { ExecutionLogService } = require('@/features/log/services/ExecutionLogService')
const { RunningTasksService } = require('@/features/core/services/RunningTasksService')

const day = '2026-12-16'
const row = (instanceId, name = instanceId) => ({
  instanceId, state: 'idle', date: day, isDuplicate: name !== instanceId,
  task: { taskId: 'tc-task-' + name, path: name + '.md', name, frontmatter: {}, isRoutine: false },
})
const timers = rows => rows.map(r => [r.instanceId, new Date(r.startTime).toISOString()]).sort()

function vault() {
  const { plugin, deltaStore, abstractStore, store } = createPluginStub()
  const adapter = plugin.app.vault.adapter
  const writes = []
  const write = adapter.write
  adapter.write = async (path, data) => {
    await write(path, data)
    if (path.endsWith('/running-task.json')) {
      seedVaultFile(store, abstractStore, path, data)
      writes.push(timers(JSON.parse(data)))
    }
  }
  adapter.exists = async path => deltaStore.has(path)
  const disk = () => timers(JSON.parse(deltaStore.get('LOGS/running-task.json') ?? '[]'))
  const logs = () => [...deltaStore].filter(([p]) => p.endsWith('.jsonl'))
    .flatMap(([, raw]) => raw.trim().split('\n').filter(Boolean).map(line => JSON.parse(line).payload))
  async function open(rows) {
    const service = new RunningTasksService(plugin)
    await service.restoreForDate({
      instances: rows, dateString: day, deletedPaths: [], hiddenRoutines: [], deletedInstances: [],
      findTaskByPath: path => rows.find(r => r.task.path === path)?.task,
      generateInstanceId: () => 'unexpected',
    })
    const active = () => timers(rows.filter(r => r.state === 'running'))
    const noop = () => {}
    const stages = []
    const host = {
      plugin, app: plugin.app, taskInstances: rows, runningTasksService: service,
      getCurrentDateString: () => day, getViewDate: () => new Date(),
      getSectionConfig: () => ({ getCurrentTimeSlot: () => '8:00-12:00' }),
      getCurrentInstance: () => null, setCurrentInstance: noop,
      startGlobalTimer: noop, restartTimerService: noop, stopTimers: noop,
      renderTaskList: noop, sortTaskInstancesByTimeOrder: noop, saveTaskOrders: noop,
      getInstanceDisplayTitle: inst => inst.task.name, hasRunningInstances: () => active().length > 0,
      tv: (_, fallback) => fallback, calculateCrossDayDuration,
      saveRunningTasksState: TaskChuteView.prototype.saveRunningTasksState,
      async removeRunningTaskRecord(params) {
        await TaskChuteView.prototype.removeRunningTaskRecord.call(this, params)
        stages.push(['removed', disk()])
      },
      executionLogService: new ExecutionLogService(plugin),
    }
    const log = host.executionLogService
    const save = log.saveTaskLog.bind(log)
    log.saveTaskLog = async (...args) => {
      await save(...args)
      stages.push(['logged', disk()])
    }
    const execution = new TaskExecutionService(host)
    return {
      rows, active,
      async start(id, minute) {
        jest.setSystemTime(new Date(day + 'T09:0' + minute + ':00Z'))
        expect(await execution.startInstance(rows.find(r => r.instanceId === id))).toBe(true)
      },
      async stop(id) {
        expect(await execution.stopInstance(rows.find(r => r.instanceId === id), new Date(day + 'T09:05:00Z'))).toBe(true)
        await host.executionLogService.ensureReconciled()
        return stages
      },
    }
  }
  return { open, disk, logs, writes, adapter }
}
beforeEach(() => jest.useFakeTimers({ now: new Date(day + 'T09:00:00Z') }))
afterEach(() => { jest.useRealTimers() })
module.exports = { vault, row }
