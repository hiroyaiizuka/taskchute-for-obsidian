const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const {safe,scan} = require('./guard.cjs')
const {expected,list,results} = require('./judge.cjs')

function sample(group = 'posted') {
  const specs = expected[group].map(title => ({title,id:title,file:"example.spec.ts",tests:[{expectedStatus:'passed',results:[{status:'passed',retry:0}]}]}))
  const events = expected[group].flatMap(title => [
    {title,id:title,event:'operations',assertions:true,mainErrors:0},
    {title,id:title,event:'finished',count:0},
  ])
  if (group==='recreate') {
    const id=specs[0].id
    events[0].mainErrors=2
    events[1].count=2
    events.unshift(...['reject-delete','reject-undo'].flatMap(phase=>[
      {id,title:id,event:'step',phase},
      {id,title:id,event:'error',role:'main',kind:'console.error',message:rejection,origin:'plugin frame',phase},
      {id,title:id,event:'step',phase:'done-'+phase},
    ]))
  }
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
    for (let n=0;n<count;n++) events.push({title:specs[1].title,id:specs[1].id,event:'error',phase:'closing',role:'main',message:'illegal access'})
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
  check([...events,{title:events[0].title,id:events[0].id,event:'error',role:'popup',kind:'console.error'}])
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
const { classify, partition, rejection, table } = require('./judge.cjs')
const closing = n => [
  {event:'step',phase:'closing:1'},
  {event:'closed',role:'popup',phase:'closing:1'},
  ...Array.from({length:n}, () => ({event:'error',phase:'closing:1',role:'main',message:'illegal access'})),
  {event:'step',phase:'returned:1'},
]
test('only exact main-window errors inside individual settings closes qualify', () => {
  const both = [...closing(3),...closing(3)]
  assert.equal(classify(both,true),'前からある症状だけ')
  assert.equal(classify(closing(4),true),'止める')
  assert.equal(classify(both,false),'止める')
  for (const [override,result] of [
    [{message:'illegal access!'},'止める'],[{role:'popup'},'止める'],[{role:null},'判定できない'],
    [{phase:null},'判定できない'],[{phase:'enter'},'止める'],
  ]) {
    const events=closing(1)
    Object.assign(events[2],override)
    assert.equal(classify(events,true),result)
  }
  assert.equal(classify(closing(2).slice(1),true),'判定できない')
  assert.equal(classify(closing(2).slice(0,-1),true),'判定できない')
})
test('recreate expects one exact console rejection for each specific operation', () => {
  const pair = ['reject-delete','reject-undo'].flatMap(phase => [
    {event:'step',phase},
    {event:'error',role:'main',kind:'console.error',message:rejection,origin:'plugin frame',phase},
    {event:'step',phase:'done-'+phase},
  ])
  assert.equal(classify(pair,true,'recreate'),'合格')
  assert.equal(classify(pair,true,'posted'),'止める')
  for (const change of [{phase:'enter'},{message:rejection+'!'},{kind:'pageerror'},{role:'popup'}]) {
    assert.equal(classify(pair.map((e,i)=>i===1?{...e,...change}:e),true,'recreate'),'止める')
  }
  assert.equal(classify(pair.slice(3),true,'recreate'),'止める')
  assert.equal(classify([pair[0],pair[1],...pair.slice(1)],true,'recreate'),'止める')
})
test('four shards cover the pristine product list exactly once', () => {
  const all = ['a','b','c','d'].map(id=>({id,title:id}))
  const shards = all.map(e=>[e])
  partition(all,shards)
  assert.throws(()=>partition(all,[...shards.slice(1),[]]))
  assert.throws(()=>partition(all,[...shards.slice(1),shards[2]]))
})
test('known close still fails the job and lists the failed test, two lost records are inconclusive', () => {
  const {report,specs,events} = sample()
  const {title,id}=specs[0]
  const record = closing(3).map(e=>({...e,title,id}))
  events[0].mainErrors=3
  events[1].count=3
  const res=specs[0].tests[0].results[0]
  res.status='failed'
  res.errors=[{message:'Error: all windows must be error-free'}]
  const check = () => results('posted',report,[...record,...events],1)
  assert.equal(check().passed,false)
  assert.match(table(check()),/tc263 posted project.*前からある症状だけ.*3件/)
  events[1].count=5
  assert.match(table(check()),/判定できない/)
  res.errors.push({message:'Timeout',location:{file:'/home/runner/spec.ts',line:56}})
  assert.match(table(check()),/止める.*時間切れ spec.ts 56/)
  assert.ok(safe(table(check())))
})
test('only annotated skips in full test runs are distinguished from failures', () => {
  const {report,events,specs}=sample('windows')
  const t=specs[0].tests[0]
  t.expectedStatus='skipped'
  t.results[0].status='skipped'
  const check = () => results('full-1',report,events.slice(2),0,specs.map(({id,file,title})=>({id,file,title})))
  assert.equal(check().passed,false)
  t.annotations=[{type:'skip'}]
  assert.equal(check().passed,true)
  assert.equal(check().rows[0].verdict,'対象外')
})
test('a post uses the current project label from the common settings helper', () => {
  const source = file => fs.readFileSync(path.join(__dirname,'specs',file+'.ts'),'utf8')
  assert.match(source('posted.spec'),/change\(page,"projectCommentsEnabled",value\)/)
  assert.match(source('common'),/projectLabel = "Show the comment button on projects"/)
})
test('the browser recorder requires the complete rejection and preserves unexpected errors', () => {
  const {EventEmitter}=require('node:events')
  const trace=require('./specs/trace.ts')
  const dir=fs.mkdtempSync(path.join(os.homedir(),'record-'))
  process.env.TC_EVIDENCE=dir
  process.env.GROUP='recreate'
  const page=new EventEmitter()
  page.context=()=>new EventEmitter()
  const emit = (text, count=2) => page.emit('console',{
    type:()=> 'error', text:()=>text, args:()=>Array(count), location:()=>({url:'plugin:taskchute-plus'}),
  })
  trace.begin('recreate','id')
  trace.watch(page)
  const logged=rejection+'\n    at test (plugin:taskchute-plus:1:2)'
  for (const phase of ['reject-delete','reject-undo']) {
    trace.step(phase)
    emit(logged)
    trace.step('done-'+phase)
  }
  assert.deepEqual(trace.expectedConsole(),['[error] '+logged,'[error] '+logged])
  assert.equal(trace.finish(),0)
  trace.begin('invalid','id2')
  trace.step('reject-delete')
  emit(rejection+' unexpectedly')
  emit(rejection,1)
  emit(rejection+'\nother')
  assert.equal(trace.finish(),3)
  const events=fs.readFileSync(path.join(dir,'events.jsonl'),'utf8').trim().split('\n').map(line=>JSON.parse(line))
  assert.deepEqual(events.filter(e=>e.event==='error').map(e=>e.message),[rejection,rejection,'other','other','other'])
})

test('exit requires matching order, cause and every saved field on both versions', () => {
  const {compare}=require('./compare-exit.cjs')
  const simulated = () => {
    const rows=[], events=[]
    for (const scenario of ['off','on','reading']) {
      const id=scenario, title='tc263 renderer change '+scenario
      const settings={project:scenario==='reading'?'unset':scenario==='on',digest:'a'.repeat(64)}
      const trace=[
        {doc:'old',event:'beforeunload'},
        {doc:'old',event:'saveSettings',id:1,reason:'flushRememberedFolderNames',...settings},
        {doc:'old',event:'saveData',id:2,reason:'flushRememberedFolderNames',...settings},
        {doc:'old',event:'saveData.end',id:2},
        {doc:'old',event:'saveSettings.end',id:1},
        {doc:'old',event:'pagehide'},
      ]
      rows.push({id,title,passed:true})
      events.push({id,event:'exitTrace',scenario,trace},{id,event:'restart',scenario,notes:true,final:{...settings},loaded:{...settings}})
    }
    return {result:{rows,passed:true},events}
  }
  const trial = simulated()
  assert.equal(compare(trial,simulated()).passed,true)
  for (const change of [
    a=>a.events[0].trace.reverse(),
    a=>a.events[0].trace[1].reason='other',
    a=>a.events[2].trace.push(...a.events[2].trace),
    a=>a.events[0].trace[1].digest='b'.repeat(64),
    a=>a.events[3].final.digest='b'.repeat(64),
    a=>a.events[1].loaded.digest='b'.repeat(64),
    a=>a.events[4].trace[2].project=false,
    a=>a.events[5].notes=false,
    a=>a.events.pop(),
    a=>a.result.rows[1].passed=false,
  ]) {
    const other=simulated()
    change(other)
    assert.equal(compare(trial,other).passed,false)
  }
})
