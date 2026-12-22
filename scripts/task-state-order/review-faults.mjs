import assert from 'node:assert/strict'

const running = 'features/core/services/RunningTasksService'
const log = 'await this.host.executionLogService.saveTaskLog(inst, durationSec)'
const write = 'async write(monthKey: string, snapshot: TaskLogSnapshot, options?: SnapshotWriteOptions): Promise<void> {'
const dispatch = 'const stdoutSplitter = new LineSplitter()'

// A different failure in the same scenario does not prove the intended fault was seen.
export const reviewFaults = {
  '02': [
    ['refresh', 'same day refresh', [[running, 'await beforeDelete?.()', 'await beforeDelete?.()\n      filtered = []']],
      ({ actual, expected }) => {
        assert.deepEqual(actual.during, expected.during)
        assert.deepEqual(actual.stages[0], ['removed', []])
      }],
    ['refresh', 'same day refresh', [['features/core/services/TaskExecutionService', log, `const { adapter } = this.host.app.vault
      const kept = await adapter.read('LOGS/running-task.json')
      await adapter.write('LOGS/running-task.json', '[]')
      ${log}
      await adapter.write('LOGS/running-task.json', kept)`]],
      ({ actual, expected }) =>
        assert.deepEqual(actual, { ...expected, stages: [expected.stages[0], ['logged', []]], lost: [[]] })],
  ],
  '04': [
    ['after-fail', 'append after-fail', [['features/log/services/BackupRestoreService',
      "${needsSeparator ? '\\n' : ''}${currentContent}", "${needsSeparator ? '\\n' : ''}"]],
      ({ actual }) => assert.deepEqual(actual, { pending: ['old'], auto: ['old'], loaded: ['old'], month: ['old'] })],
  ],
  '09': [
    ['marked', 'scheduled marked', [['features/ai-task/services/dispatchers/Dispatcher',
      dispatch, "if (new Date().getDate() === 16) this.gateway.spawnProcess({ command: request.binaryPath, args: [], env })\n    " + dispatch]],
      ({ actual }) => assert.deepEqual(actual.stages.map(s => s.children.length), [2, 0, 1])],
    ['marked', 'scheduled marked', [['features/core/views/TaskChuteView',
      'return { satisfiedPaths: satisfied, startedRuns }',
      'return { satisfiedPaths: satisfied, startedRuns: startedRuns.map(r => ({ ...r, path: "Wrong.md" })) }']],
      ({ actual }) => {
        assert.deepEqual(actual.stages.map(s => s.children.length), [1, 0, 1])
        assert.equal(actual.stages[0].started[0][1], 'Wrong.md')
      }],
  ],
  '10': [
    ['linked', 'late recovery linked', [['features/log/services/LogSnapshotWriter',
      write, write + `
    for (const rows of Object.values(snapshot.taskExecutions)) {
      const ai = rows.find(r => r.taskTitle === "Review")
      if (ai) rows.push({ ...ai })
    }`]],
      ({ actual }) => {
        assert.equal(actual.stage, 'reload')
        assert.match(actual.duplicate[0], /Review\.md/)
        assert.equal(actual.duplicate[1], '09:00:00')
      }],
    ['linked', 'late recovery linked', [[running,
      'const merged = [...preserved, ...records];',
      'const merged = [...preserved, ...records].filter(r => new Date().getMinutes() !== 3 || r.taskTitle !== "Write");']],
      row => assert.equal(row.reason, 'next partner timer'), 'UNREACHED'],
  ],
}
