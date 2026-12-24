// tally.mjs <folder> <rounds as it is> <rounds in one piece>: how often the test was red, and with what.
// Red rounds are what is counted here, so they do not fail the job. A round that did not run does.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const [, , folder, ...rounds] = process.argv
const tests = (suite) => [...(suite.specs ?? []).flatMap((spec) => spec.tests), ...(suite.suites ?? []).flatMap(tests)]

function outcome(name) {
  let report
  try {
    report = JSON.parse(readFileSync(join(folder, `${name}.json`), 'utf8'))
  } catch {
    return 'did not run'
  }
  const results = report.suites.flatMap(tests).flatMap((test) => test.results)
  if (results.length !== 1 || results[0].status === 'skipped') return 'did not run'
  if (results[0].status === 'passed') return 'green'
  // The difference is coloured, in the middle of the text.
  const said = results[0].errors.map(({ message }) => message ?? '').join('\n').replace(/\u001b\[[0-9;]*m/g, '')
  return said.includes('Adding up.Compared with last week too.') ? 'joined' : 'other'
}

let missing = 0
console.log('| the AI’s words | version | green | the two replies joined | another failure | did not run |')
console.log('|---|---|---|---|---|---|')
for (const [index, kind] of ['as-it-is', 'in-one-piece'].entries()) {
  for (const piece of ['base', 'fix']) {
    const counts = { green: 0, joined: 0, other: 0, 'did not run': 0 }
    for (let round = 1; round <= Number(rounds[index]); round++) counts[outcome(`${kind}.${piece}.${round}`)] += 1
    missing += counts['did not run']
    console.log(`| ${kind} | ${piece} | ${Object.values(counts).join(' | ')} |`)
  }
}
if (missing > 0) process.exitCode = 1
