import assert from 'node:assert/strict'
import { runCLI } from 'jest'

const known = {
  current: ['Transfer remove,pending', 'Approval no project review', 'Replay 2 Draft'],
  review: ['Transfer remove,pending'],
  selection: ['Transfer remove,pending'],
  integrated: [],
  strict: [],
  mutated: [],
}

const profile = process.argv[2] ?? 'strict'
assert(Object.hasOwn(known, profile))
const { results } = await runCLI({
  runInBand: true,
  testMatch: ['**/proposal.model.cjs'],
}, [process.cwd()])
assert.equal(results.numRuntimeErrorTestSuites, 0)
assert.equal(results.numTotalTests, 4)
assert.equal(results.numPassedTests + results.numFailedTests, 4)
const failures = results.testResults.flatMap(suite => suite.testResults)
  .flatMap(test => test.failureMessages)
  .map(message => {
    const reason = message.match(/COUNTEREXAMPLE ([^\n]+)/)?.[1]
    assert(reason, message)
    return reason
  })
assert.equal(failures.length, results.numFailedTests)
if (profile === 'mutated') {
  assert.deepEqual(failures.map(item => item.split(' ')[0]).sort(), ['Approval', 'Replay', 'Transfer'])
} else {
  assert.deepEqual(failures.sort(), known[profile].sort())
  for (const finding of failures) console.log('::warning::Known proposal counterexample ' + finding)
}
console.log(profile, 'checked', results.numPassedTests, 'passed,', failures.length, 'counterexamples')
