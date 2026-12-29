import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir, userInfo } from 'node:os'
import { join } from 'node:path'

assert.notEqual(homedir(), userInfo().homedir)
const work = mkdtempSync(join(homedir(), 'models-'))
const skill = '.agents/skills/task-state-order/'
const digest = data => createHash('sha256').update(data).digest('hex')
const lock = readFileSync('scripts/task-state-order/checker.lock')
assert.equal(digest(lock), '28c1205763cf4b19f5a085459a118cf41070a26530fd1163b1516422e9e2e24c')
const jar = readFileSync(process.env.TLC_JAR)
assert.equal(digest(jar), 'b6cd3c359d6b9f5ee8af6699fb8e0e87606cbbff644954fbe79fd8f4b68da6f7')
writeFileSync(join(work, 'tlc.jar'), jar)
writeFileSync(join(work, 'package.json'), JSON.stringify(JSON.parse(lock).packages['']))
writeFileSync(join(work, 'package-lock.json'), lock)
execFileSync('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: work })
const engines = {
  tlc: ['java', '-XX:ActiveProcessorCount=1', '-Xmx128m', '-cp', join(work, 'tlc.jar'), 'tlc2.TLC'],
  ts: [process.execPath, join(work, 'node_modules/tla/dist/cli.js')],
}

// Normal and restricted graph sizes, followed by required control path stages.
// Where broken replays the processing before a product fix, its counterexample is fixed too.
const specs = {
  Timers: [23, 14, 'open first both start stop removed logged done', 'StartFirst ReadA StartA'],
  Reconnect: [11, 8, 'attached reading waiting done'],
  Restore: [9, 8, 'old copied removed rollback committed success', 'Capture Request Append Trash Rollback'],
  Copies: [10, 5, 'both deleted logged loaded done'],
  Recovery: [8, 7, 'failed protected healthy merged done'],
  Ambient: [14, 10, 'due backoff accepted recorded reloaded checked done'],
  Interrupt: [17, 5, 'live interrupted repaired new done'],
}

function states(text, fields) {
  return text.split(/^State \d+:.*$/m).slice(1).map(block => {
    const lines = [...block.matchAll(/^\/\\ (\w+) = (.+)$/gm)]
    assert.deepEqual(lines.map(m => m[1]).sort(), fields, 'Incomplete state')
    return Object.fromEntries(lines.map(([, key, raw]) => {
      const value = raw.trim()
      if (value.startsWith('{')) {
        assert.match(value, /^\{(?:\s*"\w+"(?:,\s*"\w+")*\s*)?\}$/)
        return [key, [...value.matchAll(/"(\w+)"/g)].map(m => m[1]).sort()]
      }
      assert.match(value, /^(?:TRUE|FALSE|"\w+"|\d+)$/)
      return [key, value]
    }).sort(([a], [b]) => a.localeCompare(b)))
  })
}

function explore(name, mode, graph, engine, source, config) {
  const dir = join(work, [name, mode, graph ? 'states' : 'check', engine].join('-'))
  mkdirSync(dir)
  writeFileSync(join(dir, name + '.tla'), source)
  writeFileSync(join(dir, name + '.cfg'), config)
  const [exe, ...args] = engines[engine]
  const run = spawnSync(exe, [...args, '-workers', '1', '-config', name + '.cfg', '-dump', 'graph.dump', name + '.tla'],
    { cwd: dir, timeout: 30000, encoding: 'utf8' })
  if (run.error) throw run.error
  const output = run.stdout + run.stderr
  const fields = source.match(/^VARIABLES (.+)$/m)[1].split(/,\s*/).sort()
  if (!graph && run.status === 12) {
    assert.match(output, /Invariant Safe is violated/)
    const steps = [...output.matchAll(/^State \d+: <(\w+)/gm)].map(m => m[1])
    const trace = states(output, fields)
    assert.equal(steps[0], 'Initial')
    assert.equal(trace.length, steps.length)
    assert.ok(trace.length > 1)
    return { verdict: 'VIOLATION', steps, trace }
  }
  assert.equal(run.status, 0, output)
  assert.match(output, /Model checking completed\. No error has been found\./)
  const count = Number(output.match(/(\d+) distinct states found, 0 states left on queue\./)?.[1])
  const rows = states(readFileSync(join(dir, 'graph.dump'), 'utf8'), fields)
  const keys = rows.map(row => JSON.stringify(row)).sort()
  assert.equal(rows.length, count)
  assert.equal(new Set(keys).size, count)
  return { verdict: 'PASS', keys }
}

function compare(name, phase, graph) {
  const source = readFileSync(skill + name + '.tla', 'utf8')
  const raw = readFileSync(skill + name + '.cfg', 'utf8')
  assert.equal(raw.trim(), 'INIT Init\nNEXT Next\nCONSTANT Mode = "normal"\nINVARIANT Safe')
  const mode = phase === 'restored' ? 'control' : phase
  const config = raw.replace('"normal"', JSON.stringify(mode)).replace('INVARIANT Safe', graph ? '' : 'INVARIANT Safe')
  const results = {}
  for (const engine of Object.keys(engines)) {
    try {
      results[engine] = explore(name, phase, graph, engine, source, config)
    } catch (error) {
      console.error('ENGINE ERROR', name, phase, engine, error)
    }
  }
  assert.ok(results.tlc && results.ts, 'Missing engine result')
  assert.deepEqual(results.tlc, results.ts, 'MISMATCH ' + JSON.stringify(results))
  const result = results.ts
  if (result.keys) {
    const [normal, restricted, stages] = specs[name]
    assert.equal(result.keys.length, phase === 'normal' ? normal : restricted, 'UNREACHED graph')
    const seen = new Set(result.keys.map(k => JSON.parse(k).pc))
    for (const pc of stages.split(' ')) assert.ok(seen.has(JSON.stringify(pc)), 'UNREACHED ' + pc)
  }
  console.log('MATCH', name, phase, graph ? 'graph' : 'Safe', digest(source), digest(config), JSON.stringify(result))
  return result
}

for (const name of Object.keys(specs)) {
  const controls = new Map()
  const transient = name === 'Timers' ? ['removedOnly', 'loggedOnly', 'doneOnly'] : []
  for (const phase of ['control', 'broken', ...transient, 'restored', 'normal']) {
    for (const graph of [true, false]) {
      try {
        const result = compare(name, phase, graph)
        if (phase === 'control') controls.set(graph, result)
        if (phase === 'restored') assert.deepEqual(result, controls.get(graph))
        if (transient.includes(phase)) {
          const stage = JSON.stringify(phase.replace('Only', ''))
          if (graph) {
            const expected = controls.get(true).keys.map(key => {
              const row = JSON.parse(key)
              if (row.first === '"A"' && row.pc === stage) row.disk = []
              return JSON.stringify(row)
            }).sort()
            assert.deepEqual(result.keys, expected, 'Only the specified intermediate state may change')
          } else {
            assert.equal(result.verdict, 'VIOLATION', 'Transient fault escaped')
            assert.equal(result.trace.at(-1).pc, stage)
            assert.deepEqual(result.trace.at(-1).disk, [])
          }
          continue
        }
        if (graph) continue
        if (phase === 'broken') {
          assert.equal(result.verdict, 'VIOLATION', 'Fault escaped')
          const wanted = specs[name][3]
          if (wanted) assert.equal(result.steps.slice(1).join(' '), wanted)
        } else if (result.verdict !== 'PASS') {
          console.error('VIOLATION', name, phase, result.steps)
          process.exitCode = 1
        }
      } catch (error) {
        console.error('CHECK ERROR', name, phase, graph, error)
        process.exitCode = 1
      }
    }
  }
}
