// count.mjs <jest json> <out>: totals and one "status file > test" line per test that did not pass. Never a failure message.
import { readFileSync, writeFileSync } from 'node:fs'
const [, , from, to] = process.argv
const r = JSON.parse(readFileSync(from, 'utf8'))
const rows = r.testResults.flatMap((f) => {
  const name = f.name.replace(/\\/g, '/').replace(/^.*\/tests\//, 'tests/')
  if (f.assertionResults.length === 0) return [`no-tests ${name}`]
  return f.assertionResults.filter((a) => a.status !== 'passed').map((a) => `${a.status} ${name} > ${a.fullName}`)
})
const head = `passed ${r.numPassedTests} failed ${r.numFailedTests} skipped ${r.numPendingTests} total ${r.numTotalTests} files ${r.numTotalTestSuites} files-failed ${r.numFailedTestSuites}`
writeFileSync(to, [head, ...rows.sort()].join('\n') + '\n')
console.log(head)
if (r.numTotalTests === 0) process.exit(1)
