const fs = require('node:fs')
const assert = require('node:assert/strict')
const result = JSON.parse(fs.readFileSync('proof/result.json', 'utf8'))
const tests = result.testResults.flatMap(file => file.assertionResults)
const failures = tests.filter(test => test.status === 'failed').map(test => test.fullName).sort()
console.log({ failures, passed: result.numPassedTests })
assert.equal(tests.length, Number(process.env.TOTAL))
assert.equal(result.numRuntimeErrorTestSuites, 0)
assert.equal(result.wasInterrupted, false)
assert.equal(new Set(tests.map(test => test.fullName)).size, tests.length)
assert.equal(result.numPassedTests + failures.length, tests.length)
const rows = fs.readFileSync('proof/rows.jsonl', 'utf8').trim().split('\n').map(line => JSON.parse(line))
const actual = {}
for (const test of tests) {
  const entries = rows.filter(row => row.test === test.fullName)
  for (const at of ['before', 'reopened', 'finished', 'verdict']) assert.equal(entries.filter(row => row.at === at).length, 1, test.fullName + ' ' + at)
  const { issues } = entries.find(row => row.at === 'verdict').seen
  assert.equal(issues.length > 0, test.status === 'failed')
  if (issues.length) {
    assert.equal(test.failureMessages.length, 1)
    assert.match(test.failureMessages[0], /expect\(received\)\.toEqual\(expected\)/)
    actual[test.fullName] = issues
  }
}
fs.writeFileSync('proof/failures.json', JSON.stringify(actual, null, 2) + '\n')
assert.equal(Number(process.argv[2]), failures.length ? 1 : 0)
assert.deepEqual(actual, require('./' + process.env.SIDE + '.json'))
