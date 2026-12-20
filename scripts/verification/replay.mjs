import assert from 'node:assert/strict'
import { runCLI } from 'jest'

const early = {
  'Transfer: remove': 'Transfer lost at remove',
  'Transfer: pending': 'Transfer partial save',
}
const known = {
  current: {
    ...early,
    'Approval: only a live, approved, unchanged project can be replaced': 'Approval no project review',
    'Replay: resending a successful field preserves the manual edit': 'Replay 2 Draft',
  },
  review: early,
  selection: early,
  integrated: {},
  strict: {},
  mutated: {},
}

const profile = process.argv[2] ?? 'strict'
assert(Object.hasOwn(known, profile))
const { results } = await runCLI({
  runInBand: true,
  testMatch: ['**/proposal.model.cjs'],
}, [process.cwd()])
assert.equal(results.numRuntimeErrorTestSuites, 0)
assert.equal(results.numTotalTests, 10)
assert.equal(results.numPassedTests + results.numFailedTests, 10)
const tests = results.testResults.flatMap(suite => suite.testResults)
const failures = tests.flatMap(test =>
  test.failureMessages.map(message => {
    const reason = message.match(/^\s*(?:Error: )?COUNTEREXAMPLE ([^\n]+)/m)?.[1]
    assert(reason, message)
    return [test.title, reason]
  }),
)
assert.equal(failures.length, results.numFailedTests)
if (profile === 'mutated') {
  assert.deepEqual(failures.map(([, reason]) => reason.split(' ')[0]).sort(), ['Approval', 'Replay', 'Transfer'])
} else {
  const expected = { ...known[profile] }
  for (const test of tests) {
    if (profile === 'current' && test.status === 'passed' && Object.hasOwn(expected, test.title)) {
      console.log('::warning::Recheck and retire resolved finding ' + expected[test.title])
      delete expected[test.title]
    }
  }
  assert.equal(new Set(tests.map(test => test.title)).size, 10)
  assert.deepEqual(Object.fromEntries(failures), expected)
  for (const [, finding] of failures) console.log('::warning::Known proposal counterexample ' + finding)
}
console.log(profile, 'checked', results.numPassedTests, 'passed,', failures.length, 'counterexamples')
