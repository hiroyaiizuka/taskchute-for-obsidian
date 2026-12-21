import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'

const read = path => readFileSync(path, 'utf8')
const base = read('Inbox.cfg')
assert.equal(base, 'CONSTANT EarlyRemove = FALSE\nINIT Init\nNEXT Next\nINVARIANT Transfer RetainPending\n')

// TLC 1.8.0 and tla 0.0.24 agree on every state, including the ordered traces.
const cases = [
  {
    rule: 'Transfer', counts: [11, 9, 1], actions: 'Initial Exists Read Stop Remove',
    digest: '96f389635b39351b69a703f9a6d34b085031ba5b56a59faa5764791a6e871b00',
  },
  {
    rule: 'RetainPending', counts: [13, 11, 2], actions: 'Initial Exists Read Remove LeavePending',
    digest: '37fed651fa4c8cfd07e10848e29b29ee4cb1711610d3b838b39e8ccbc4e65011',
  },
  {
    counts: [25, 15, 0],
    digest: '8ab7a30d2235e0f91171694ebc052a999e97df2676c6de4335caa1681a9bcd35',
  },
]

for (const { rule, counts, actions, digest } of cases) {
  const args = ['node_modules/tla/dist/cli.js', '-workers', '1', '-config']
  if (rule) {
    writeFileSync('Early.cfg', base.replace('FALSE', 'TRUE').replace('Transfer RetainPending', rule))
    args.push('Early.cfg')
  } else {
    args.push('Inbox.cfg', '-dump', 'normal.dump')
  }
  const { status, stdout, stderr, error } = spawnSync(process.execPath, [...args, 'Inbox.tla'], {
    encoding: 'utf8', timeout: 60000,
  })
  if (error) throw error
  const log = stdout + stderr
  console.log(log)
  assert.equal(status, rule ? 12 : 0)
  const summaries = [...log.matchAll(/^(\d+) states generated, (\d+) distinct states found, (\d+) states left on queue\.$/gm)]
  assert.deepEqual(summaries.map(match => match.slice(1).map(Number)), [counts])
  const errors = log.match(/^Error:.*$/gm) ?? []
  const completed = /^Model checking completed\. No error has been found\.$/m.test(log)
  assert.equal(completed, !rule)
  if (rule) {
    assert.deepEqual(errors, ['Error: Invariant ' + rule + ' is violated.', 'Error: The behavior up to this point is:'])
    const steps = [...log.matchAll(/^State \d+: <(\w+)/gm)].map(match => match[1])
    assert.equal(steps.join(' '), actions)
  } else {
    assert.deepEqual(errors, [])
  }

  const states = (rule ? log : read('normal.dump')).split(/^State \d+:.*$/m).slice(1).map(block => {
    const values = block.match(/^\/\\ \w+ = .+$/gm) ?? []
    assert.equal(values.length, 5)
    return values.sort().join('\n')
  })
  if (!rule) states.sort()
  const actual = createHash('sha256').update(states.join('\n\n')).digest('hex')
  assert.equal(actual, digest, 'Recompare Inbox with TLC before changing the expected states')
  console.log('Verified', rule ?? 'deferred removal', counts, actual)
}
