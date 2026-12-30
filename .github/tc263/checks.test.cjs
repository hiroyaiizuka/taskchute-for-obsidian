const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const {safe,scan} = require('./guard.cjs')
const {expected,list,results} = require('./judge.cjs')

function sample(group = 'posted') {
  const specs = expected[group].map(title => ({title,tests:[{expectedStatus:'passed',results:[{status:'passed',retry:0}]}]}))
  const events = expected[group].flatMap(title => [
    {title,event:'operations',assertions:true,mainErrors:0},
    {title,event:'finished',count:0},
  ])
  return {report:{suites:[{specs}], errors:[]},events,specs}
}
test('all jobs have exact lists and complete records', () => {
  for (const [group,titles] of Object.entries(expected)) {
    const {report,events} = sample(group)
    assert.equal(list(group,report).length,titles.length)
    assert.equal(results(group,report,events,0).passed,true)
  }
})
test('missing, extra, renamed, duplicate and out-of-order tests stop the run', () => {
  for (const mode of ['empty','extra','renamed','duplicate','order']) {
    const {report,specs} = sample('comments')
    if (mode === 'empty') specs.length = 0
    if (mode === 'extra') specs.push(specs[0])
    if (mode === 'renamed') specs[0].title = 'unknown'
    if (mode === 'duplicate') specs[0].tests.push(specs[0].tests[0])
    if (mode === 'order') specs.reverse()
    assert.throws(() => list('comments',report))
  }
})
test('even three or four illegal access exceptions fail while retaining all operation results', () => {
  for (const count of [3,4]) {
    const {report,events,specs} = sample('comments')
    for (let n=0;n<count;n++) events.push({title:specs[1].title,event:'error',phase:'closing',role:'main',message:'illegal access'})
    const result = results('comments',report,events,0)
    assert.equal(result.passed,false)
    assert.equal(result.rows[1].errorCount,count)
    assert.equal(result.rows[1].operations[0].assertions,true)
    assert.equal(result.rows[3].passed,true)
  }
})
test('a popup error, console error, missing record, failed operation or runner error cannot pass', () => {
  const {report,events} = sample()
  const check = e => assert.equal(results('posted',report,e,0).passed,false)
  check([])
  check([events[0]])
  check([{...events[0],mainErrors:1},events[1]])
  check([{...events[0],assertions:false},events[1]])
  check([...events,{title:events[0].title,event:'error',role:'popup',kind:'console.error'}])
  assert.equal(results('posted',report,events,1).passed,false)
  assert.throws(() => list('posted',{...report,errors:[{}]}))
})
test('skips, retries and unexpected failures fail', () => {
  const {report,events,specs} = sample()
  for (const r of [{status:'skipped',retry:0},{status:'passed',retry:1},{status:'failed',retry:0}]) {
    specs[0].tests[0].results = [r]
    assert.equal(results('posted',report,events,0).passed,false)
  }
})
test('only sanitized text passes', () => {
  assert.ok(safe('main: 3 illegal access at closing'))
  for (const value of ['/Users/example/file','/home/runner/work','C:\\Users\\Example','/tmp/demo','file:///abc','test@example.invalid',
    'ghp_'+'x'.repeat(36),'sk-'+'y'.repeat(25),'-----BEGIN PRIVATE KEY-----','password=test','Bearer sample']) {
    assert.equal(safe(value),false)
  }
})
test('unknown files, incomplete image sets, paths and links block the upload', () => {
  const dir = fs.mkdtempSync(path.join(os.homedir(),'guard-'))
  const write = (name,text) => fs.writeFileSync(path.join(dir,name),text)
  write('versions.txt','test')
  write('selection.json','[]')
  scan(dir,false)
  assert.throws(() => scan(dir,true))
  write('result.json','/home/runner/work')
  assert.throws(() => scan(dir,false))
  write('result.json','{}')
  fs.symlinkSync('versions.txt',path.join(dir,'build.txt'))
  assert.throws(() => scan(dir,false))
  write('private.log','sample')
  assert.throws(() => scan(dir,false))
})
