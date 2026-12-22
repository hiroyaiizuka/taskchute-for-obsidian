import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { cpSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { homedir, userInfo } from 'node:os'

assert.notEqual(homedir(), userInfo().homedir)
const root = mkdtempSync(join(homedir(), 'replay-'))
for (const item of ['src', 'tests', '__mocks__', 'jest.config.js', 'tsconfig.json',
  'tsconfig.test.json', 'package.json', 'manifest.json']) {
  cpSync(item, join(root, item), { recursive: true })
}
symlinkSync(resolve('node_modules'), join(root, 'node_modules'), 'dir')

const scenarios = {
  '02': 'refresh stale visible background external',
  '03': 'delayed completed missing duplicate pending-next pending-old',
  '04': 'after-fail before-fail after-success before-success',
  '07': 'base copy natural',
  '08': 'before missed delivered pair-before pair-missed pair-delivered screen service',
  '09': 'marked failure terminal headless wait-headless wait-terminal',
  '10': 'solo linked terminal detached',
}

const view = 'features/core/views/TaskChuteView'
const faults = {
  '02': ['visible', 'stop only visible', view,
    'save(runningInstances, viewDateString)',
    'save(this.taskInstances.some(i => i.state === "done") ? [] : runningInstances, viewDateString)'],
  '03': ['delayed', 'attach delayed', 'features/ai-task/services/AiTaskManager',
    'if (!exit || internal.cliExitFile !== path', 'if (!exit || exit.exitCode === 7 || internal.cliExitFile !== path'],
  '04': ['after-fail', 'append after-fail', 'features/log/services/BackupRestoreService',
    'const mergedContent = this.mergeRollbackDeltaContent(quarantinedContent, currentContent)',
    'const mergedContent = quarantinedContent'],
  '07': ['base', 'stop base then reverse rows', 'features/core/services/RunningTasksService',
    'const sameId = instances.filter((inst) => inst.instanceId === record.instanceId)',
    'const sameId = instances.filter((inst) => inst.state === "idle" && inst.instanceId !== record.instanceId)'],
  '08': ['delivered', 'retry after recovery delivered', 'services/DayStatePersistenceService',
    'month.days[dateKey] = cloneDayState(state);', 'month.days[dateKey] = { ...cloneDayState(state), duplicatedInstances: [] };'],
  '09': ['marked', 'scheduled marked', 'features/ai-task/services/AiTaskAmbientScheduleStateStore',
    'return this.getState().executions[normalizedIdentity]?.lastExecutedDate === dateKey', 'return false'],
  '10': ['solo', 'late recovery solo', view, 'if (targets.length === 0) continue',
    'if (targets.length === 0) { await this.runningTasksService.deleteByInstanceOrPath({ taskPath: record.taskPath }); continue }'],
}

function run(id, phase) {
  const broken = phase === 'broken'
  const [label, title] = faults[id]
  const report = join(root, phase + id + '.json')
  const args = ['node_modules/jest/bin/jest.js', '--runInBand', '--json', '--outputFile', report,
    '--testMatch=**/task-state-order/' + id + '.order.cjs']
  if (broken) args.push('--testNamePattern=^' + title + '$')
  const result = spawnSync(process.execPath, args, { cwd: root, encoding: 'utf8', timeout: 90000 })
  if (result.error) throw result.error
  console.log(phase, id, result.stdout)
  if (result.signal) throw new Error('Interrupted Jest ' + result.signal)
  const rows = result.stdout.split(/\r?\n/).filter(line => line.startsWith('ORDER '))
    .map(line => JSON.parse(line.slice(6)))
  const names = (broken ? [label] : scenarios[id].split(' ')).map(s => id + '-' + s)
  const summary = JSON.parse(readFileSync(report, 'utf8'))
  const assertions = summary.testResults.flatMap(t => t.assertionResults)
  const errors = assertions.filter(t => t.status === 'failed' &&
    !t.failureMessages.every(msg => /VIOLATION \d\d-/.test(msg)))
  if (errors.length || summary.numRuntimeErrorTestSuites || !assertions.length) {
    console.error('UNEXPECTED', phase, id, result.stderr, errors)
    process.exitCode = 1
  }
  assert.deepEqual(rows.map(r => r.name).sort(), names.sort(), 'UNREACHED ' + phase + id)
  assert.equal(summary.numPassedTests + summary.numFailedTests,
    names.length - Number(names.includes('03-pending-old')), 'UNREACHED test')
  if (!broken) assert.equal(summary.numPendingTests + summary.numTodoTests, 0)
  const failed = rows.filter(r => r.verdict === 'VIOLATION').map(r => r.name).sort()
  assert.equal(rows.filter(r => r.verdict === 'PASS').length + failed.length, names.length)
  for (const name of failed) assert.ok(assertions.some(t => t.status === 'failed' &&
    t.failureMessages.some(message => message.includes(name))), 'Missing Jest failure for ' + name)
  assert.equal(summary.numFailedTests > 0, failed.length > 0)
  assert.equal(result.status, failed.length ? 1 : 0, result.stderr)
  if (broken) assert.deepEqual(failed, names, 'Fault escaped')
  else if (failed.length) {
    console.error('VIOLATION', phase, failed)
    process.exitCode = 1
  }
  return failed
}

function check(id, stage, action) {
  try { return action() } catch (error) {
    console.error(error.message.includes('UNREACHED') ? 'UNREACHED' : 'UNEXPECTED', id, stage, error)
    process.exitCode = 1
  }
}

for (const id of Object.keys(scenarios).sort()) {
  const [label, , path, original, mutant] = faults[id]
  const file = join(root, 'src', path + '.ts')
  const baseline = check(id, 'normal', () => run(id, 'normal'))
  check(id, 'broken', () => {
    const source = readFileSync(file, 'utf8')
    assert.equal(source.split(original).length, 2, 'Mutation site drift')
    assert.ok(baseline && !baseline.includes(id + '-' + label), 'Control must pass before mutation')
    try {
      writeFileSync(file, source.replace(original, mutant))
      run(id, 'broken')
      console.log('CAUGHT', id, path, original, '=>', mutant)
    } finally {
      writeFileSync(file, source)
    }
  })
  check(id, 'restored', () => {
    assert.deepEqual(readFileSync(file), readFileSync('src/' + path + '.ts'))
    const restored = run(id, 'restored')
    assert.deepEqual(restored, baseline)
    console.log('RESTORED', id, restored)
  })
}
