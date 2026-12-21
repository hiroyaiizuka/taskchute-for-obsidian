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

export function checkCoverage(output, dump) {
  assert.match(output, /Model checking completed\. No error has been found\./)
  assert.match(output, /^78 states generated, 55 distinct states found, 0 states left on queue\.$/m)
  const graph = states(dump)
  assert.equal(graph.length, 55)
  assert.equal(new Set(graph).size, 55)
  for (const op of ['open', 'reload', 'merge', 'rename', 'warm', 'cold', 'replace']) {
    assert(graph.some(row => row.includes('op = "' + op + '"') &&
      row.includes('a = "done"') && row.includes('b = "done"')), 'No terminal state for ' + op)
  }
  return graph.sort()
}

function explore(dir, tool, config, fault, invariant) {
  mkdirSync(dir)
  copyFileSync(join(skill, 'Month.tla'), join(dir, 'Month.tla'))
  const cfg = config.replace('"none"', JSON.stringify(fault))
    .replace(/^INVARIANTS .+$/m, invariant ? 'INVARIANT ' + invariant : '')
  writeFileSync(join(dir, 'Month.cfg'), cfg)
  const [exe, ...args] = tool
  const run = spawnSync(exe, [...args, '-workers', '1', '-config', 'Month.cfg',
    '-dump', 'graph.dump', 'Month.tla'],
  { cwd: dir, encoding: 'utf8', timeout: 30000 })
  if (run.error) throw run.error
  const output = run.stdout + run.stderr
  writeFileSync(join(dir, 'result.log'), output)
  if (run.status === 0) {
    const graph = checkCoverage(output, readFileSync(join(dir, 'graph.dump'), 'utf8'))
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

export function checkModel(work, compare) {
  const config = readFileSync(join(skill, 'Month.cfg'), 'utf8')
  const rules = config.match(/^INVARIANTS (.+)$/m)[1].split(' ')
  assert.match(config, /^CONSTANT Fault = "none"$/m)
  const tool = install(work)
  const reference = compare && referenceChecker(work)
  const problems = []
  assert.deepEqual(rules, ['Guard', 'Fresh', 'Import', 'Replace', 'Background', 'Cold',
    'KeepSave', 'KeepPath', 'KeepBackup'])
  for (const [fault, rule, expected] of [['none', null], ...rules.map(rule => ['none', rule]), ...broken]) {
    const label = fault + '-' + (rule ?? 'graph')
    try {
      const result = explore(join(work, label), tool, config, fault, rule)
      if (reference) {
        const independent = explore(join(work, 'tlc-' + label), reference, config, fault, rule)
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
  assert.equal(problems.length, 0, 'Model failures: ' + problems.join(', '))
}
