const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const windows = [1,2,3,4].map(i => 'settings window launch ' + i)
const exit = ['off','on','reading'].map(mode=>'tc263 renderer change '+mode)
const close = Array.from({length:12},(_,i)=>'close and restart '+(i+1))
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
  folder: ['two populated folders keep their notes and the explicit off across restarts'],
  posted: ['tc263 posted project'],
  exit, 'exit-control':exit,
  close, 'close-control':close,
  images: ['three screenshots of project comments'],
  windows, control: windows,
}
function flatten(suite) {
  return [...(suite.specs || []), ...(suite.suites || []).flatMap(flatten)]
}
const {inspect,rejection} = require('./classify.cjs')
const classify = (...args) => inspect(...args).verdict
const isFull = group => /^full-[1-4]$/.test(group)
const {safe} = require('./guard.cjs')
// Some task-* filenames resemble a key to the upload scanner. Keep the Playwright ID and title.
const fileLabel = file => file && safe(file) ? file : ''
const identity = spec => ({id:spec.id,file:fileLabel(spec.file),title:spec.title})
function manifest(report) {
  assert.deepEqual(report.errors, [], 'runner errors')
  const specs = flatten(report)
  for (const spec of specs) assert.ok(spec.id && spec.title, 'test identity missing')
  assert.ok(specs.length, 'empty test list')
  for (const spec of specs) assert.equal(spec.tests.length, 1, 'duplicate or missing test')
  assert.equal(new Set(specs.map(s=>s.id)).size,specs.length,'duplicate IDs')
  return specs
}
function partition(all, shards) {
  assert.equal(shards.length,4)
  assert.equal(new Set(all.map(s=>s.id)).size,all.length)
  assert.ok(shards.every(shard=>shard.length))
  const ordered = specs => specs.map(identity).sort((a,b)=>a.id.localeCompare(b.id))
  assert.deepEqual(ordered(all),ordered(shards.flat()),'shards do not cover the original list exactly once')
}
function list(group, report, original) {
  const specs = manifest(report)
  if (!isFull(group)) {
    assert.ok(expected[group]?.length, 'unknown group')
    assert.deepEqual(specs.map(s => s.title), expected[group], 'unexpected test selection')
  }
  if (original || isFull(group)) assert.deepEqual(specs.map(identity), original, 'changed product test list')
  return specs
}
function reason(error) {
  const message = error.message || ''
  const location = error.location
  const file = location?.file ? fileLabel(path.basename(location.file)) : ''
  const line = location?.line
  const kind = /console errors \/ uncaught exceptions in Obsidian|all windows must be error-free/.test(message) ? '窓のエラー' :
    /timeout|timed out/i.test(message) ? '時間切れ' : /inconclusive/i.test(message) ? '前提を再現できず' :
    /(?:expect\(|Expected:)/.test(message) ? '期待値と不一致' : '試験の例外'
  const method = message.match(/\b(?:to[A-Z]\w+|locator\.\w+|page\.\w+)\b/)?.[0]
  return {file,line,kind,method}
}
function results(group, report, events, code, original) {
  const specs = list(group, report, original)
  const rows = specs.map(spec => {
    const tests = spec.tests[0]
    const data = events.filter(e => e.id === spec.id)
    const raw = data.filter(e => e.event === 'error')
    const finished = data.filter(e => e.event === 'finished')
    const ops = data.filter(e => e.event === 'operations')
    const statuses = tests.results.map(r => r.status)
    const failures = tests.results.flatMap(r => (r.errors || []).map(reason))
    const once = statuses.length === 1 && tests.results[0].retry === 0
    const skipped = isFull(group) && once && tests.expectedStatus === 'skipped' && statuses[0] === 'skipped' &&
      tests.annotations?.some(a=>a.type==='skip') && !raw.length && !failures.length
    const observed = ops.length === 1 && finished.length === 1 && finished[0].count === raw.length &&
      ops[0].mainErrors === data.slice(0,data.indexOf(ops[0])).filter(e=>e.event==='error' && e.role==='main').length
    const check = inspect(data, observed ? ops[0].assertions : undefined, group)
    let verdict = check.verdict
    if (skipped) verdict = '対象外'
    else if (!once || tests.expectedStatus !== 'passed' || !['passed','failed'].includes(statuses[0]) ||
      failures.some(f=>f.kind !== '窓のエラー') || ops.some(o=>o.assertions===false) ||
      (statuses[0]==='failed' && !failures.length)) verdict = '止める'
    else if (statuses[0] !== 'passed' && verdict === '合格') verdict = '判定できない'
    const passed = verdict === '合格' && statuses[0] === 'passed' && !failures.length
    return {...identity(spec),statuses,failures,operations:ops, ...check, verdict,
      errorCount:check.errors.length,passed,skipped:!!skipped}
  })
  const passed = code === 0 && rows.some(r=>r.passed) && rows.every(r => r.passed || r.skipped) &&
    events.every(e => specs.some(s=>s.id===e.id && s.title===e.title))
  return { group, code, rows, passed }
}
function table({group,rows,passed,code}) {
  const failed = rows.filter(r=>!r.passed && !r.skipped)
  const skipped = rows.filter(r=>r.skipped).length
  const lines = [
    '### ' + group + '　' + (passed?'合格':'不合格') + '　終了コード ' + code,
    '全' + rows.length + '件　合格' + rows.filter(r=>r.passed).length + '件　不合格' + failed.length + '件　対象外' + skipped + '件',
    '', '| 試験 | 判定 | 操作の確認 | 区間・窓・件数、失敗の理由 |','|---|---|---|---|',
  ]
  const escape = value => value.replace(/[|<>\r\n]/g,' ')
  for (const row of rows) {
    if (row.passed && !row.expected.length && isFull(group)) continue
    const notes = row.failures.map(f => [f.kind,f.method,f.file,f.line].filter(Boolean).join(' '))
    if (row.errors.length) notes.push('エラー計' + row.errors.length + '件')
    if (row.verdict === '判定できない') notes.push('区間・窓・件数または操作結果の記録不足')
    if (group==='recreate' && row.expected.length!==2) notes.push('保存拒否の文・件数・区間を確認できず')
    for (const c of row.closes.filter(c=>c.count)) notes.push('閉じ操作' + c.number + 'で' + c.count + '件')
    for (const key of new Set(row.errors.map(e=>[e.phase,e.role,e.kind,e.message].join(' ')))) notes.push(key)
    for (const phase of row.expected) notes.push(phase + ' 保存拒否1件を確認')
    const op = row.operations[0]
    const check = op ? op.assertions ? '通過' : '失敗' : '未確認'
    lines.push('| ' + escape((row.file || row.id) + ' ' + row.title) + ' | ' + row.verdict + ' | ' + check + ' | ' +
      escape(notes.join('、') || row.statuses.join(',') || '記録なし') + ' |')
  }
  return lines.join('\n')+'\n'
}
if (require.main === module) {
  const [mode,file,code] = process.argv.slice(2)
  const group = process.env.GROUP
  const out = name => path.join(process.env.TC_EVIDENCE, name)
  const json = name => JSON.parse(fs.readFileSync(name,'utf8'))
  const baseline = name => manifest(json(path.join(process.env.HOME,name+'.json'))).map(identity)
  try {
    const report = json(file)
    if (mode === 'list') {
      let original
      if (isFull(group)) {
        const shards = [1,2,3,4].map(n=>baseline('part-'+n))
        partition(baseline('original'),shards)
        original = shards[Number(group.at(-1))-1]
      } else if (group==='comments' || group==='round') original = baseline('original')
      const selected = list(group,report,original).map(identity)
      fs.writeFileSync(out('selection.json'),JSON.stringify(selected,null,2))
      console.log(group, selected.length, 'tests selected')
    } else {
      const events = fs.existsSync(out('events.jsonl')) ?
        fs.readFileSync(out('events.jsonl'),'utf8').trim().split('\n').map(s => JSON.parse(s)) : []
      const summary = results(group,report,events,Number(code),json(out('selection.json')))
      fs.writeFileSync(out('result.json'),JSON.stringify(summary,null,2))
      fs.writeFileSync(out('summary.md'),table(summary))
      if (!summary.passed) process.exitCode = 1
    }
  } catch {
    if (mode === 'run') fs.writeFileSync(out('summary.md'),
      '### ' + group + '　不合格\n\n判定できない。実行記録が不完全か、選択した一覧と一致しません。\n')
    console.error('Incomplete or unexpected test record for',group,mode)
    process.exitCode = 1
  }
}
module.exports = { expected, list, results, classify, partition, rejection, table }
