import console from 'node:console'
import process from 'node:process'
import assert from 'node:assert/strict'
import { spawnSync, execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync, mkdirSync, copyFileSync } from 'node:fs'
import { join } from 'node:path'
import { createHash } from 'node:crypto'

const skill = '.agents/skills/day-state'
const broken = [
  ['global', 'Guard', ['FailedRead', 'BackgroundReload', 'SaveOtherDay', 'TryProvisional']],
  ['skipWait', 'Fresh', ['BeginSave', 'ClearMonth', 'ReadAfterClear', 'CommitSave', 'SaveOtherDay']],
  ['suppress', 'Fresh', ['BeginSave', 'CommitSave', 'ClearMonth', 'ReadAfterClear', 'SaveOtherDay']],
]

const month = {
  name: 'Month', generated: 78, count: 55,
  ops: ['open', 'reload', 'merge', 'rename', 'warm', 'cold', 'replace'],
  rules: ['Guard', 'Fresh', 'Import', 'Replace', 'Background', 'Cold', 'KeepSave', 'KeepPath', 'KeepBackup'],
  controls: broken,
}

const writeFirst = ['BeginWrite', 'BeginImport', 'WriteFile', 'ResolveRead', 'WriteImport']
const readFirst = ['BeginImport', 'BeginWrite', 'WriteFile', 'ResolveRead', 'WriteImport']
const later = ['BeginImport', 'BeginWrite', 'WriteFile', 'NextUpdate', 'ResolveRead', 'WriteImport', 'NotifyAgain']
const failedRead = ['BeginImport', 'BeginWrite', 'WriteFile', 'FailAdditional']
const peerNotice = [...failedRead, 'PeerInput', 'ResolvePeer']
const arrival = ['PublishRename', 'SerializeRename', 'Deliver', 'DetectExternal', 'StartArrival']
const settle = ['FlushRename', 'ApplyArrival', 'NotifyAgain']
const revision = ['PublishRename', 'SerializeRename', 'CaptureFirst', 'CaptureLatest',
  'WriteRenamed', 'MergeOriginal', 'MergeLatest', 'NotifyAgain']
const boundaries = {
  name: 'Boundaries', generated: 176, count: 144,
  ops: ['rename', 'merge', 'hidden', 'later', 'laterOnly', 'replace', 'clean', 'retry', 'reread', 'pending',
    'arrival', 'edit', 'delete', 'append'],
  rules: ['Path', 'PreserveAppend', 'Incoming', 'Visibility', 'Later', 'BothInputs', 'WholeMonth', 'Saved',
    'NoEarlyWrite', 'AfterNotification', 'Consumed', 'PeerResult', 'Arrival', 'NewPathOnly', 'Revision'],
  controls: [
    ['staleMonth', 'Path', ['CheckRename', 'LoadAppend', 'ReserveRename', 'ReserveAppend', 'CommitRename', 'CommitAppend']],
    ['skipRecheck', 'PreserveAppend', ['CheckRename', 'LoadAppend', 'ReserveAppend', 'ReserveRename', 'CommitAppend', 'CommitRename']],
    ['waitFirst', 'Incoming', writeFirst],
    ['discard', 'Incoming', readFirst],
    ['trustPath', 'Visibility', writeFirst],
    ['trustRead', 'Later', later],
    ['latestOnly', 'BothInputs', later],
    ['revive', 'WholeMonth', readFirst],
    ['dirty', 'Saved', ['QueueThree', 'SaveFirst', 'RestoreMonth', 'TryEdit', 'SettleEdit', 'CompareAgain', 'Clear']],
    ['unsafe', 'NoEarlyWrite', failedRead],
    ['forget', 'AfterNotification', [...failedRead, 'ReadNotification', 'WriteImport']],
    ['private', 'PeerResult', peerNotice],
    ['oldEdit', 'PeerResult', peerNotice],
    ['oldDelete', 'PeerResult', peerNotice],
    ['keepOld', 'PeerResult', peerNotice],
    ['leak', 'Consumed', peerNotice],
    ['waitRename', 'Arrival', [...arrival, ...settle]],
    ['replayOld', 'NewPathOnly', [...arrival, ...settle]],
    ['unqueued', 'Arrival', [...arrival, 'CommitPeerFirst', ...settle]],
    ['loseEdit', 'Revision', revision],
    ['loseDelete', 'Revision', revision],
    ['loseLater', 'Revision', revision],
  ],
  checkpoints: [
    ['rename', 'writing', 'leading'], ['rename', 'writing', 'waiting'],
    ['merge', 'writing', 'reading'], ['merge', 'writing', 'captured'],
    ['hidden', 'writing', 'waiting'], ['replace', 'writing', 'waiting'], ['replace', 'writing', 'reading'],
    ['later', 'saved', 'reading'], ['laterOnly', 'saved', 'reading'],
    ['clean', 'saved', 'restored'], ['retry', 'rejected', 'restored'], ['retry', 'retrying', 'restored'],
    ['reread', 'done', 'reading'], ['reread', 'done', 'unreadable'], ['reread', 'done', 'ready'],
    ['pending', 'done', 'unreadable'],
    ['arrival', 'start', 'external'], ['arrival', 'published', 'external'],
    ['arrival', 'published', 'start'], ['arrival', 'writing', 'start'], ['arrival', 'writing', 'external'],
    ['arrival', 'writing', 'scheduled'], ['arrival', 'writing', 'captured'],
    ['arrival', 'done', 'captured'], ['arrival', 'done', 'notify'],
    ...['edit', 'delete'].flatMap(op => [[op, 'writing', 'single'], [op, 'done', 'single']]),
    ...['edit', 'delete', 'append'].flatMap(op => [
      [op, 'writing', 'original'], [op, 'writing', 'twice'],
      [op, 'done', 'twice'], [op, 'done', 'changedRef'],
    ]),
    ...['peer', 'append', 'edit', 'delete', 'restore'].flatMap(event => [
      ['pending', event, 'notice'], ['pending', event, 'duplicate'],
    ]),
  ],
}

function install(dir) {
  const lock = readFileSync('scripts/day-state/checker.lock', 'utf8')
  const { packages } = JSON.parse(lock)
  assert.equal(packages['node_modules/tla'].version, '0.0.24')
  for (const [name, entry] of Object.entries(packages)) {
    if (name) assert.match(entry.integrity, /^sha512-[A-Za-z0-9+/]{86}==$/)
  }
  writeFileSync(join(dir, 'package.json'), JSON.stringify(packages['']))
  writeFileSync(join(dir, 'package-lock.json'), lock)
  execFileSync('npm', ['ci', '--ignore-scripts', '--no-fund', '--no-audit'], { cwd: dir })
  return [process.execPath, join(dir, 'node_modules/tla/dist/cli.js')]
}

function referenceChecker(work) {
  const jar = readFileSync(process.env.TLC_JAR)
  assert.equal(createHash('sha256').update(jar).digest('hex'),
    'b6cd3c359d6b9f5ee8af6699fb8e0e87606cbbff644954fbe79fd8f4b68da6f7', 'Expected TLC 1.8.0')
  const pinned = join(work, 'tla2tools.jar')
  writeFileSync(pinned, jar)
  return ['java', '-XX:ActiveProcessorCount=1', '-Xmx128m', '-cp', pinned, 'tlc2.TLC']
}

function states(text) {
  return text.split(/^State \d+:.*$/m).slice(1).map(block => {
    const fields = block.match(/^\/\\ \w+ = .+$/gm)
    assert.equal(fields?.length, 7)
    return fields.sort().join('\n')
  })
}

export function checkCoverage(output, dump, spec = month) {
  assert.match(output, /Model checking completed\. No error has been found\./)
  assert(output.split(/\r?\n/).includes(spec.generated + ' states generated, ' + spec.count +
    ' distinct states found, 0 states left on queue.'), 'Incomplete exploration of ' + spec.name)
  const graph = states(dump)
  assert.equal(graph.length, spec.count)
  assert.equal(new Set(graph).size, spec.count)
  const stages = new Set(graph.map(row =>
    ['op', 'a', 'b'].map(key => row.match(new RegExp(' ' + key + ' = "([^"]+)"'))[1]).join('/')))
  for (const op of spec.ops) {
    assert(stages.has(op + '/start/start'), 'No initial state for ' + op)
    assert(stages.has(op + '/done/done'), 'No terminal state for ' + op)
  }
  for (const stage of spec.checkpoints ?? []) assert(stages.has(stage.join('/')), 'Missing ' + stage)
  if (spec.ops.includes('arrival')) {
    // A correct final file alone cannot tell whether we exercised both delivery times.
    const settled = graph.filter(row => row.includes('op = "arrival"') && row.includes('b = "done"'))
    assert.deepEqual(settled.map(row => /loaded = .*"incoming"/.test(row)).sort(), [false, true],
      'Expected both rename payloads at readback')
  }
  return graph.sort()
}

function explore(dir, tool, spec, config, fault, invariant) {
  mkdirSync(dir)
  const source = spec.name + '.tla'
  const file = spec.name + '.cfg'
  copyFileSync(join(skill, source), join(dir, source))
  const cfg = config.replace('"none"', JSON.stringify(fault))
    .replace(/^INVARIANTS .+$/m, invariant ? 'INVARIANT ' + invariant : '')
  writeFileSync(join(dir, file), cfg)
  const [exe, ...args] = tool
  const run = spawnSync(exe, [...args, '-workers', '1', '-config', file,
    '-dump', 'graph.dump', source],
  { cwd: dir, encoding: 'utf8', timeout: 30000 })
  if (run.error) throw run.error
  const output = run.stdout + run.stderr
  writeFileSync(join(dir, 'result.log'), output)
  if (run.status === 0) {
    const graph = checkCoverage(output, readFileSync(join(dir, 'graph.dump'), 'utf8'), spec)
    return { graph }
  }
  assert.equal(run.status, 12, output)
  const failed = output.match(/Invariant (\w+) is violated/)?.[1]
  assert(invariant && failed === invariant, output)
  const steps = [...output.matchAll(/^State \d+: <(\w+)/gm)].map(match => match[1])
  const trace = states(output)
  assert.equal(trace.length, steps.length)
  assert.equal(steps.shift(), 'Initial')
  return { failed, steps, trace }
}

function runSpec(work, spec, tool, reference, problems) {
  const config = readFileSync(join(skill, spec.name + '.cfg'), 'utf8')
  const rules = config.match(/^INVARIANTS (.+)$/m)[1].split(' ')
  assert.match(config, /^CONSTANT Fault = "none"$/m)
  assert.deepEqual(rules, spec.rules)
  const checks = [['none', null], ...rules.map(rule => ['none', rule]), ...spec.controls]
  for (const [fault, rule, expected] of checks) {
    const label = spec.name + '-' + fault + '-' + (rule ?? 'graph')
    try {
      const result = explore(join(work, label), tool, spec, config, fault, rule)
      if (reference) {
        const independent = explore(join(work, 'tlc-' + label), reference, spec, config, fault, rule)
        assert.deepEqual(result, independent)
        console.log('TLC matched', label)
      }
      if (expected) {
        assert.deepEqual(result.steps, expected)
        console.log('CONTROL', label, result.steps.join(' → '))
      } else if (result.failed) {
        console.error('FAIL', label, result.steps.join(' → '), result.trace.at(-1))
        problems.push(label)
      } else {
        console.log('PASS', label, result.graph.length, 'states')
      }
    } catch (error) {
      console.error(label, error)
      problems.push(label)
    }
  }
}

export function checkModel(work, compare) {
  const tool = install(work)
  const reference = compare && referenceChecker(work)
  const problems = []
  for (const spec of [month, boundaries]) {
    try {
      runSpec(work, spec, tool, reference, problems)
    } catch (error) {
      console.error(spec.name, error)
      problems.push(spec.name)
    }
  }
  assert.equal(problems.length, 0, 'Model failures: ' + problems.join(', '))
}
