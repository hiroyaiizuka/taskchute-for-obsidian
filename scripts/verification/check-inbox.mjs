import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'

const read = path => readFileSync(path, 'utf8')
const base = read('Inbox.cfg')
assert.equal(base, 'CONSTANT EarlyRemove = FALSE\nINIT Init\nNEXT Next\nINVARIANT Transfer RetainPending\n')

// TLC 1.8.0 and tla 0.0.24 agree on every state, including the ordered traces.
const inbox = [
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

const receipts = [
  {
    fault: 'lostClaim', rule: 'Once', counts: [32, 26, 11],
    actions: 'Initial Start Create Reload Scan',
    digest: '828b75d1248501b233a19b6aeda912270b56f5d549d654f733cc1eaba2b5608d',
  },
  {
    fault: 'missingRetry', rule: 'Pending', counts: [35, 28, 11],
    actions: 'Initial Start Create Record FailLater',
    digest: 'ff688f74dcd4c085d72391a480dd03c39be0ad26212e954e6f5ea46288c74b8c',
  },
  {
    fault: 'forgetRetry', rule: 'Pending', counts: [86, 56, 3],
    actions: 'Initial Start Create Record FailLater Reload Scan FailFormatted RetryLater',
    digest: '4f8e2925094be5d81d5d3b9c00137dbd7508d00981c82ea31bb0bddaf951461e',
  },
  {
    fault: 'takeAll', rule: 'Pending', counts: [79, 51, 4],
    actions: 'Initial Start Create Record Reload Scan Gap ResendFormatted',
    digest: 'f333e08650ea7dcb6ae36a4deb8fb8bca31d1e31b87345b9d8d3a75f921e9172',
  },
  {
    fault: 'bypass', rule: 'Approval', counts: [24, 22, 11],
    actions: 'Initial Preview Decide Apply',
    digest: '2467063b4da1011386b690e66f8a26ada1ce733265a9addd123222af0024265c',
  },
  {
    fault: 'repeat', rule: 'Approval', counts: [73, 49, 7],
    actions: 'Initial Preview Decide Apply Reload Edit Replay',
    digest: 'd578e38c243cabae54b4b119ac1568e1a8bdd7de90b1bdce74d0e1b4306a9470',
  },
  {
    fault: 'noWrite', rule: 'Progress', counts: [89, 57, 1],
    actions: 'Initial Preview Decide Apply Reload Replay Changed ApproveNew SaveNew',
    digest: 'fb247b584f52a4701e6a311bee4a2ecd190a827c0d66732a2eb169596a2ad9a7',
  },
  {
    counts: [92, 58, 0],
    digest: '1a11d817cd5f2437d85a153ef448cc99351385489913ba9a7ee62bbc804a0756',
  },
]

const config = read('Receipts.cfg')
assert.equal(config, 'CONSTANT Fault = "none"\nINIT Init\nNEXT Next\nINVARIANT Once Pending Approval Progress\n')
for (const job of inbox) {
  const input = job.rule ? base.replace('FALSE', 'TRUE').replace('Transfer RetainPending', job.rule) : base
  check('Inbox', 5, job, input)
}
for (const job of receipts) {
  check('Receipts', 11, job, job.fault ? config.replace('"none"', JSON.stringify(job.fault)) : config)
}

function check(model, width, { fault, rule, counts, actions, digest }, input) {
  const cfg = model + '-run.cfg'
  const dump = model + '.dump'
  writeFileSync(cfg, input)
  const args = ['node_modules/tla/dist/cli.js', '-workers', '1', '-config', cfg]
  if (!rule) args.push('-dump', dump)
  console.log('Checking', model, fault ?? rule ?? 'normal')
  const { status, stdout, stderr, error } = spawnSync(process.execPath, [...args, model + '.tla'], {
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

  const states = (rule ? log : read(dump)).split(/^State \d+:.*$/m).slice(1).map(block => {
    const values = block.match(/^\/\\ \w+ = .+$/gm) ?? []
    assert.equal(values.length, width)
    return values.sort().join('\n')
  })
  if (!rule) states.sort()
  const actual = createHash('sha256').update(states.join('\n\n')).digest('hex')
  assert.equal(actual, digest, 'Recompare ' + model + ' with TLC before changing the expected states')
  console.log('Verified', model, fault ?? rule ?? 'normal', counts, actual)
}
