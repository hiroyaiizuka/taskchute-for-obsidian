const assert = require('node:assert/strict')
const result = require(process.cwd() + '/proof/desktop.json')
const expected = { 'C reload': 'before,half', 'A stop reload': 'before,after,half', 'A stop stay': '' }
assert.equal(result.errors.length, 0)
assert.equal(result.suites.length, 1)
const runs = result.suites[0].specs.flatMap(spec => spec.tests.flatMap(test => test.results.map(run => ({ name: spec.title, run }))))
assert.equal(runs.length, 9)
for (const [name, lost] of Object.entries(expected)) {
  const selected = runs.filter(row => row.name === name)
  assert.equal(selected.length, 3)
  for (const { run } of selected) {
    console.log(name, run.status, run.stdout.map(item => item.text), run.errors.map(error => error.message))
    assert.equal(run.status, lost ? 'failed' : 'passed')
    assert.equal(run.errors.length, lost ? 1 : 0)
    if (lost) assert.ok(run.errors[0].message.includes('Missing from chat and agent: ' + lost + '\n'))
  }
}
