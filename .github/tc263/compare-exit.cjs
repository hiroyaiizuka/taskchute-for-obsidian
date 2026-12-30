const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const {scan} = require('./guard.cjs')
const {expected} = require('./judge.cjs')

function read(group, sha) {
  const dir = path.join('paired', 'tc263-' + group)
  scan(dir, false)
  const text = name => fs.readFileSync(path.join(dir, name), 'utf8')
  const versions = text('versions.txt').trim().split('\n')
  assert.equal(versions[0],process.env.GITHUB_SHA)
  assert.equal(versions[1],sha)
  assert.equal(versions[3],'group=' + group + ' obsidian=1.13.7')
  const result = JSON.parse(text('result.json'))
  assert.equal(result.group,group)
  assert.deepEqual(result.rows.map(row=>row.title),expected[group])
  const events = text('events.jsonl').trim().split('\n').map(line=>JSON.parse(line))
  return {result,events}
}

function extract({result,events}, scenario) {
  const row = result.rows.find(r=>r.title==='tc263 renderer change '+scenario)
  const one = event => {
    const found = events.filter(e=>e.id===row.id && e.event===event && e.scenario===scenario)
    assert.equal(found.length,1)
    return found[0]
  }
  const {trace} = one('exitTrace')
  const {notes,final,loaded} = one('restart')
  assert.deepEqual(loaded,final)
  assert.equal(notes,true)
  const writes = trace.filter(e=>e.event==='saveSettings' || e.event==='saveData')
  const choice = scenario==='reading' ? 'unset' : scenario==='on'
  assert.equal(final.project,choice)
  assert.match(final.digest,/^[a-f0-9]{64}$/)
  for (const e of writes) {
    assert.equal(e.project,choice)
    assert.match(e.digest,/^[a-f0-9]{64}$/)
    assert.equal(e.reason,'flushRememberedFolderNames')
  }
  const data = writes.filter(e=>e.event==='saveData')
  assert.equal(data.at(-1)?.digest,final.digest)
  const old = data.filter(e=>e.doc==='old')
  assert.equal(old.length,1)
  assert.equal(writes.length,2*data.length)
  assert.equal(trace.filter(e=>e.event==='saveData.end').length,data.length)
  assert.equal(trace.filter(e=>e.event==='saveSettings.end').length,data.length)
  const order = trace.filter(e=>['start','beforeunload','pagehide','saveSettings','saveData','saveData.end','saveSettings.end'].includes(e.event))
    .map(({doc,event,reason,id})=>({doc,event,reason,id}))
  return {passed:row.passed, old:old.length, total:data.length, order, payload:writes.map(e=>e.digest), disk:final.digest}
}

function compare(product,control) {
  const lines = ['### 終了前後の保存を開発版と照合','',
    '|条件|古い画面の保存回数（製品／開発版）|全保存回数（製品／開発版）|順番・理由|設定の内容・再読込|判定|',
    '|---|---|---|---|---|---|']
  let passed = product.result.passed && control.result.passed
  for (const scenario of ['off','on','reading']) {
    try {
      const a=extract(product,scenario), b=extract(control,scenario)
      const order = JSON.stringify(a.order)===JSON.stringify(b.order)
      const same = JSON.stringify(a.payload)===JSON.stringify(b.payload) && a.disk===b.disk
      const ok = a.passed && b.passed && order && same
      lines.push(`| ${scenario} | ${a.old}／${b.old} | ${a.total}／${b.total} | ${order?'一致':'差あり'} | ${same?'一致':'差あり'} | ${ok?'合格':'止める'} |`)
      passed &&= ok
    } catch {
      passed = false
      lines.push('| '+scenario+' | — | — | — | 記録不足または保存の条件違反 | 止める |')
    }
  }
  return {passed, summary:lines.join('\n')+'\n'}
}
if (require.main===module) {
  try {
    const product=read('exit',process.env.PRODUCT_SHA)
    const control=read('exit-control','544e72b6048daca4358503d63ee728696bb3a4cc')
    const {summary,passed}=compare(product,control)
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY,summary)
    if (!passed) process.exitCode=1
  } catch {
    console.error('Missing or inconsistent exit evidence')
    process.exitCode=1
  }
}
module.exports={compare}
