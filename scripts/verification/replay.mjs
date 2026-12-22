import assert from 'node:assert/strict'
import { basename } from 'node:path'
import { runCLI } from 'jest'
import { product } from './profiles.mjs'

const control = {
  'Transfer: remove': 'Transfer lost at remove',
  'Transfer: pending': 'Transfer partial save',
  'Approval: only a live, approved, unchanged project can be replaced': 'Approval no project review',
  'Replay: resending a successful field preserves the manual edit': 'Replay 2 Draft',
}

const profile = process.argv[2] ?? 'strict'
const stage = profile === 'mutated' ? profile : product(profile)
const suites = { 'proposal.model.cjs': 10 }
if (stage === 'review' || stage === 'selection') {
  if (profile === 'strict' && !process.env.PROPOSAL_DUMP) console.log('Replay only. Run check.sh to compare explored states.')
  else assert(process.env.PROPOSAL_DUMP, 'Run check.sh to supply the explored Receipts states')
  suites['proposal.saves.cjs'] = 6
  if (stage === 'selection') suites['proposal.selection.cjs'] = 10
}
const { results } = await runCLI({
  runInBand: true,
  testMatch: Object.keys(suites).map(file => '**/' + file),
}, [process.cwd()])
assert.equal(results.numRuntimeErrorTestSuites, 0)
assert.deepEqual(Object.fromEntries(results.testResults.map(suite =>
  [basename(suite.testFilePath), suite.testResults.length],
)), suites)
const total = Object.values(suites).reduce((sum, n) => sum + n, 0)
assert.equal(results.numTotalTests, total)
assert.equal(results.numPassedTests + results.numFailedTests, total)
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
  const expected = stage === 'control' ? control : {}
  assert.equal(new Set(tests.map(test => test.title)).size, total)
  assert.deepEqual(Object.fromEntries(failures), expected)
  for (const [, finding] of failures) console.log('::warning::Known proposal counterexample ' + finding)
}
console.log(profile, 'checked', results.numPassedTests, 'passed,', failures.length, 'counterexamples')
