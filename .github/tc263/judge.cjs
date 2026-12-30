const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const windows = [1,2,3,4].map(i => 'settings window launch ' + i)
const expected = {
  comments: [
    'the switch hides the button and keeps a post and draft, independently of today',
    'the switch also reaches the open project inside the command center',
    'an unset switch stays off across a plugin reload without a settings write',
    'keeps the button only until explicitly switched off, even across a restart',
  ],
  round: ["the round button opens the comments on the project, and today's"],
  rename: ['a renamed project retains its draft and receives the only post'],
  recreate: ['a stale delete and held Enter cannot write to a recreated note'],
  folder: ['a held project choice survives saving today and two restarts'],
  posted: ['tc263 posted project'],
  exit: ['tc263 renderer change'],
  images: ['three screenshots of project comments'],
  windows, control: windows,
}
function flatten(suite) {
  return [...(suite.specs || []), ...(suite.suites || []).flatMap(flatten)]
}
function list(group, report) {
  assert.ok(expected[group]?.length, 'unknown group')
  assert.deepEqual(report.errors, [], 'runner errors')
  const specs = flatten(report)
  assert.deepEqual(specs.map(s => s.title), expected[group], 'unexpected test selection')
  for (const spec of specs) assert.equal(spec.tests.length, 1, 'duplicate or missing test')
  return specs
}
function results(group, report, events, code) {
  const specs = list(group, report)
  const rows = specs.map(spec => {
    const tests = spec.tests[0]
    const data = events.filter(e => e.title === spec.title)
    const errors = data.filter(e => e.event === 'error')
    const finished = data.filter(e => e.event === 'finished')
    const ops = data.filter(e => e.event === 'operations')
    const observed = ops.length === 1 && ops[0].assertions === true && ops[0].mainErrors === 0 &&
      finished.length === 1 && finished[0].count === 0 && errors.length === 0
    const statuses = tests.results.map(r => r.status)
    const passed = observed && tests.expectedStatus === 'passed' && statuses.length === 1 && statuses[0] === 'passed' &&
      tests.results[0].retry === 0
    const failures = tests.results.flatMap(r => (r.errors || []).map(e => ({
      line: e.location?.line, column: e.location?.column,
      kind: /timeout/i.test(e.message) ? 'timeout' : /inconclusive/i.test(e.message) ? 'inconclusive' : 'failure',
    })))
    return { title:spec.title, statuses, failures, operations:ops, errorCount:errors.length, errors, passed }
  })
  return { group, code, rows, passed:code === 0 && rows.every(r => r.passed) &&
    events.every(e => expected[group].includes(e.title)) }
}
if (require.main === module) {
  const [mode,file,code] = process.argv.slice(2)
  const group = process.env.GROUP
  const out = name => path.join(process.env.TC_EVIDENCE, name)
  try {
    const report = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (mode === 'list') {
      const titles = list(group,report).map(s => s.title)
      fs.writeFileSync(out('selection.json'),JSON.stringify(titles,null,2))
      console.log(group, titles.length, 'tests selected')
    } else {
      const events = fs.readFileSync(out('events.jsonl'),'utf8').trim().split('\n').map(s => JSON.parse(s))
      const summary = results(group,report,events,Number(code))
      fs.writeFileSync(out('result.json'),JSON.stringify(summary,null,2))
      for (const r of summary.rows) console.log(r.title, r.statuses.join(','), r.errorCount, 'errors')
      if (!summary.passed) process.exitCode = 1
    }
  } catch {
    console.error('Incomplete or unexpected test record for',group,mode)
    process.exitCode = 1
  }
}
module.exports = { expected, list, results }
