import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { cpSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { homedir, userInfo } from 'node:os'
import { reviewFaults } from './review-faults.mjs'

assert.notEqual(homedir(), userInfo().homedir)
// The expected log times are UTC, so any other zone would report false violations.
assert.equal(Intl.DateTimeFormat().resolvedOptions().timeZone, 'UTC', 'Run with TZ=UTC')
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

const { deepEqual } = assert
const view = 'features/core/views/TaskChuteView'
const execution = 'features/core/services/TaskExecutionService'
const merge = 'private mergeRollbackDeltaContent(quarantinedContent: string, currentContent: string | null): string {'
const faults = {
  '02': ['visible', 'stop only visible', [[execution, 'const heatmap = new HeatmapService({',
    "await this.host.app.vault.adapter.write('LOGS/running-task.json', '[]')\n      const heatmap = new HeatmapService({"]],
  ({ actual, expected }) => deepEqual(actual, { ...expected, lost: [[]], after: [], views: [[], []] })],
  '03': ['delayed', 'attach delayed', [['features/ai-task/services/AiTaskManager',
    'if (!exit || internal.cliExitFile !== path', 'if (!exit || exit.exitCode === 7 || internal.cliExitFile !== path']],
  ({ actual: { saved, reread } }) => {
    deepEqual([saved.cli, saved.notes[0].slice(1, 3)], [null, ['succeeded', 0]])
    deepEqual(reread, saved)
  }],
  '04': ['after-fail', 'append after-fail', [['features/log/services/BackupRestoreService',
    merge, merge + "\n    quarantinedContent = ''"]],
  ({ actual }) => deepEqual(actual, { pending: ['new'], auto: ['new'], loaded: ['new'], month: ['new'] })],
  '07': ['base', 'stop base then reverse rows', [['features/core/services/RunningTasksService',
    'const sameId = instances.filter((inst) => inst.instanceId === record.instanceId)',
    'const sameId = instances.filter((inst) => inst.state === "idle" && inst.instanceId !== record.instanceId)']],
  ({ actual, expected }) => {
    const [[kept]] = expected.running
    deepEqual(actual.rows.filter(([id]) => id === kept).map(([, state]) => state), ['idle', 'running'])
    deepEqual({ ...actual, rows: null }, { ...expected, rows: null })
  }],
  '08': ['delivered', 'retry after recovery delivered', [['services/DayStatePersistenceService',
    'month.days[dateKey] = cloneDayState(state);', 'month.days[dateKey] = { ...cloneDayState(state), duplicatedInstances: [] };']],
  ({ actual, expected }) => deepEqual(actual, { ...expected, persisted: false })],
  // Either the mark or the live run may stop a second launch, so the fault ignores both.
  '09': ['marked', 'scheduled marked', [
    ['features/ai-task/services/AiTaskAmbientScheduler', 'this.options.stateStore.isExecuted(', 'false && this.options.stateStore.isExecuted('],
    [view, 'if (alreadySatisfied) {', 'if (alreadySatisfied && pathInstances.some(i => i.state !== "idle")) {'],
  ], ({ actual }) => {
    deepEqual(actual.stages.map(s => s.children.length), [1, 1, 1])
    assert.equal(actual.marked, true)
  }],
  '10': ['solo', 'late recovery solo', [[view, 'if (targets.length === 0) continue',
    'if (targets.length === 0) { await this.runningTasksService.deleteByInstanceOrPath({ taskPath: record.taskPath }); continue }']],
  ({ actual, expected }) =>
    deepEqual(actual, { ...expected, disk: [expected.personal], rows: [expected.personal] })],
}

function run(id, phase, fault) {
  const broken = Boolean(fault)
  const [label, title, , verify, verdict = 'VIOLATION'] = fault ?? []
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
    !t.failureMessages.every(msg => /(?:VIOLATION|UNREACHED) \d\d-/.test(msg)))
  if (errors.length || summary.numRuntimeErrorTestSuites || !assertions.length) {
    console.error('UNEXPECTED', phase, id, result.stderr, errors)
    process.exitCode = 1
  }
  assert.deepEqual(rows.map(r => r.name).sort(), names.sort(), 'UNREACHED ' + phase + id)
  assert.equal(summary.numPassedTests + summary.numFailedTests,
    names.length - Number(names.includes('03-pending-old')), 'UNREACHED test')
  if (!broken) assert.equal(summary.numPendingTests + summary.numTodoTests, 0)
  const failures = rows.filter(r => ['VIOLATION', 'UNREACHED'].includes(r.verdict))
  const failed = failures.map(r => r.name).sort()
  assert.equal(rows.filter(r => r.verdict === 'PASS').length + failed.length, names.length)
  for (const row of failures) {
    // 03 may report both pending IDs in one comma-separated Jest error.
    const message = new RegExp(row.verdict + ' (?:[\\w-]+,)*' + row.name + '\\b')
    assert.ok(assertions.some(t => t.status === 'failed' && t.failureMessages.some(msg => message.test(msg))),
      'Missing Jest failure for ' + row.name)
  }
  assert.equal(summary.numFailedTests > 0, failed.length > 0)
  assert.equal(result.status, failed.length ? 1 : 0, result.stderr)
  if (broken) {
    assert.deepEqual(failed, names, 'Fault escaped')
    assert.equal(rows[0].verdict, verdict)
    verify(rows[0])
  } else if (failed.length) {
    for (const kind of ['VIOLATION', 'UNREACHED']) {
      const group = failures.filter(row => row.verdict === kind).map(row => row.name).sort()
      if (group.length) console.error(kind, phase, group)
    }
    process.exitCode = 1
  }
  return failures.map(row => row.verdict + ' ' + row.name).sort()
}

function check(id, stage, action) {
  try { return action() } catch (error) {
    console.error(error.message.includes('UNREACHED') ? 'UNREACHED' : 'UNEXPECTED', id, stage, error)
    process.exitCode = 1
  }
}

function inject(id, phase, fault, baseline) {
  const [label, , edits] = fault
  const files = edits.map(([path, original, mutant]) => {
    const file = join(root, 'src', path + '.ts')
    const source = readFileSync('src/' + path + '.ts', 'utf8')
    assert.equal(readFileSync(file, 'utf8'), source)
    assert.equal(source.split(original).length, 2, 'Mutation site drift')
    return { file, source, broken: source.replace(original, () => mutant) }
  })
  assert.ok(baseline && !baseline.some(s => s.endsWith(' ' + id + '-' + label)), 'Control must pass before mutation')
  try {
    for (const { file, broken } of files) writeFileSync(file, broken)
    run(id, phase, fault)
    console.log('CAUGHT', id, edits)
  } finally {
    for (const { file, source } of files) {
      writeFileSync(file, source)
      assert.equal(readFileSync(file, 'utf8'), source)
    }
  }
}

for (const id of Object.keys(scenarios).sort()) {
  const baseline = check(id, 'normal', () => run(id, 'normal'))
  const controls = [faults[id], ...(reviewFaults[id] ?? [])]
  controls.forEach((fault, index) => {
    const phase = index ? 'broken-' + index + '-' : 'broken'
    check(id, phase, () => inject(id, phase, fault, baseline))
  })
  check(id, 'restored', () => {
    const restored = run(id, 'restored')
    assert.deepEqual(restored, baseline)
    console.log('RESTORED', id, restored)
  })
}
