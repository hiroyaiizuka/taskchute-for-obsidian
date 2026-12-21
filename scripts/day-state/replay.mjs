import console from 'node:console'
import process from 'node:process'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const old = '0edb7751a54a7ed994716b9c9e2fc229692d8968'
const comparison = '15afb530b0bf82cc6383e242923cf51312300bd5'
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim()
const source = 'src/services/DayStatePersistenceService.ts'

function snapshot(dir, tree, read = git) {
  mkdirSync(dir)
  const archive = join(dir, 'src.tar')
  read('archive', '--output', archive, tree, 'src')
  execFileSync('tar', ['-xf', archive, '-C', dir])
  symlinkSync(resolve('node_modules'), join(dir, 'node_modules'), 'dir')
  for (const file of ['__mocks__', 'tests/setup', 'tests/views/taskchute-view/noteEventsHarness.ts',
    'tests/services/day-state.harness.cjs', 'tests/services/day-state.controls.cjs',
    'tests/services/day-state.replay.cjs', 'tests/services/day-state.routes.cjs',
    'tests/services/day-state.edges.cjs', 'tests/services/day-state.retry.cjs',
    'tests/services/day-state.sync.cjs', 'tests/services/day-state.imports.cjs', 'tests/services/day-state.updates.cjs',
    'tests/services/day-state.reread.cjs', 'tests/services/day-state.pending.cjs',
    'tests/services/day-state.arrival.cjs', 'tests/services/day-state.notify.cjs', 'tests/services/day-state.changes.cjs',
    'tsconfig.json', 'tsconfig.test.json', 'jest.config.js', 'package.json']) {
    cpSync(file, join(dir, file), { recursive: true })
  }
  console.log('Read', tree, 'src', read('rev-parse', tree + ':src'), 'persistence', read('rev-parse', tree + ':' + source))
}

function inject(dir, before, after, method) {
  const file = join(dir, source)
  const text = readFileSync(file, 'utf8')
  const start = method ? text.indexOf(method) : 0
  const end = method ? text.indexOf('\n  }', start) : text.length
  assert(start >= 0 && end > start, 'Missing method: ' + method)
  const scope = text.slice(start, end)
  assert.equal(scope.split(before).length, 2, 'Fault no longer targets one site: ' + before)
  writeFileSync(file, text.slice(0, start) + scope.replace(before, after) + text.slice(end))
}

const groups = {
  routes: ['AFifo', 'BFifo', 'CqueueSlow', 'Cprior', 'Cserial'],
  updates: ['laterOnly', 'restoreRead', 'restorePending'],
  reread: ['rereadClean', 'rereadFailure'],
  pending: ['pendingPeer', 'pendingLater', 'pendingEdit', 'pendingDelete', 'pendingRestore'],
  sync: ['renamePending', 'laterSync'],
  arrival: ['renamePrior', 'renameArrival'],
  changes: ['editSingle', 'deleteSingle', 'editTwice', 'deleteTwice', 'appendTwice'],
  retry: ['retryClean', 'retryAfterFailure'],
  edges: ['releaseFirst', 'appendFirst', 'merge same month at read', 'merge same month at write'],
}

export function compareProduct(work, product, group) {
  assert(group === 'product' || group === 'append' || Object.hasOwn(groups, group))
  assert.match(product, /^[0-9a-f]{40}$/)
  assert.match(git('cat-file', '-t', product), /^(commit|tree)$/)
  const head = git('rev-parse', 'HEAD')
  if (process.env.GITHUB_ACTIONS === 'true') assert.equal(head, process.env.GITHUB_SHA)
  console.log('Verifier', head, 'product', product)
  if (group === 'product') {
    console.log('Verifier parents', git('show', '-s', '--format=%P', head))
    if (git('cat-file', '-t', product) === 'commit') console.log('Product parents', git('show', '-s', '--format=%P', product))
  }
  const dir = join(work, group)
  snapshot(dir, product)
  return runTests(dir, undefined, group === 'product' ? undefined : group)
}

function runTests(dir, control, group) {
  const suites = ['replay', ...Object.keys(groups)]
  const appendOnly = group === 'append'
  const suite = control ? 'controls' : appendOnly ? 'changes' : group ?? '{' + suites.join(',') + '}'
  const cases = appendOnly ? ['appendTwice'] : group ? groups[group] : Object.values(groups).flat()
  const args = ['node_modules/jest/bin/jest.js', '--runInBand', '--testMatch', '**/day-state.' + suite + '.cjs',
    '--json', '--outputFile=result.json', '--verbose']
  if (appendOnly) args.push('--testNamePattern=^appendTwice$')
  const run = spawnSync(process.execPath, args, {
    cwd: dir, stdio: ['ignore', 'pipe', 'inherit'], encoding: 'utf8', timeout: 120000,
    env: { ...process.env, DAY_STATE_CONTROL: control ?? '' },
  })
  if (run.error) throw run.error
  process.stdout.write(run.stdout)
  const result = JSON.parse(readFileSync(join(dir, 'result.json'), 'utf8'))
  assert.equal(result.numRuntimeErrorTestSuites, 0)
  assert.equal(result.testResults.length, group || control ? 1 : suites.length)
  const tests = result.testResults.flatMap(suite => suite.assertionResults)
    .filter(test => !appendOnly || test.fullName === 'appendTwice')
  let unreached = 0
  if (!control) {
    const outputs = run.stdout.split('\n').filter(line => line.startsWith('{"name":')).map(line => JSON.parse(line))
    assert.deepEqual(outputs.map(row => row.name).sort(), [...cases].sort(), 'Incomplete disk readback')
    for (const name of cases) {
      const test = tests.find(item => item.fullName === name)
      assert(['passed', 'failed'].includes(test?.status), 'Missing ' + name)
      const row = outputs.find(item => item.name === name)
      assert(row.final && row.reread && row.log && row.writes.length > 0)
      const missing = test.failureMessages.some(message => /UNREACHED (additional read failure|pending comments|rename input)/.test(message))
      if (missing) unreached++
      console.log(name, missing ? 'UNREACHED' : test.status === 'passed' ? 'PASS' : 'FAIL')
    }
  }
  const failures = tests.filter(test => test.status !== 'passed').map(test => test.fullName)
  const counts = { old: 3, guard: 1, wait: 2, suppress: 1, routes: 5, edges: 4, retry: 2, sync: 2, updates: 3,
    reread: 2, pending: 5, arrival: 2, changes: 5, append: 1 }
  assert.equal(tests.length, counts[control ?? group] ?? 42, 'Reconcile day-state scenarios')
  if (!control) {
    assert.equal(run.status, failures.length ? 1 : 0)
    return unreached && unreached === failures.length ? 2 : run.status
  }
  assert(!failures.length, 'Failed scenarios: ' + failures.join(', '))
  assert.equal(run.status, 0)
  if (control) console.log('CONTROL reproduced', control, tests.map(test => test.fullName))
}

export function replay(work, attempt) {
  const head = git('rev-parse', 'HEAD')
  console.log('Product', head, 'parents', git('show', '-s', '--format=%P', head))
  if (process.env.GITHUB_ACTIONS === 'true') assert.equal(head, process.env.GITHUB_SHA)
  assert.equal(git('status', '--porcelain', '--untracked-files=all', '--', 'src'), '')
  attempt('current product', () => {
    const dir = join(work, 'current')
    snapshot(dir, head)
    assert.equal(runTests(dir), 0, 'Current product failed or incomplete')
  })
  attempt('fixed old control', () => {
    const dir = join(work, 'old')
    snapshot(dir, old)
    runTests(dir, 'old')
  })

  console.log('Temporary merge parents', head, comparison)
  const scratch = join(work, 'objects.git')
  git('clone', '--shared', '--bare', '--quiet', '.', scratch)
  const read = (...args) => git('-C', scratch, ...args)
  const tree = read('merge-tree', '--write-tree', head, comparison)
  assert.match(tree, /^[a-f0-9]{40}$/)
  const faults = [
    ['guard', 'return generation !== this.readGeneration(monthKey);', 'return false;'],
    ['wait', 'while (this.monthWrites.has(monthKey)) {', 'if (false) {', 'private async loadMonth('],
    ['suppress', 'await this.writeDay(monthKey, month, dateKey, state, generation);',
      'return;'],
  ]
  for (const [label, before, after, method] of faults) {
    attempt(label, () => {
      const dir = join(work, label)
      snapshot(dir, tree, read)
      inject(dir, before, after, method)
      runTests(dir, label)
    })
  }
  attempt('unmodified merge', () => {
    const dir = join(work, 'merged')
    snapshot(dir, tree, read)
    assert.equal(runTests(dir), 0, 'Temporary merge failed or incomplete')
  })
}
