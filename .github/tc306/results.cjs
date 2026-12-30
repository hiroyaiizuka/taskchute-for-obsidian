const fs=require('node:fs')
const assert=require('node:assert/strict')
const flatten=s=>[...(s.specs||[]),...(s.suites||[]).flatMap(flatten)]
const report=JSON.parse(fs.readFileSync(process.argv[2],'utf8'))
const specs=flatten(report)
if (report.errors.length || specs.length!==(process.argv[3]==='list'?1:8) || specs.some(s=>s.line!==157 ||
    !s.file.endsWith('projects/project-comments.spec.ts') ||
    s.title!=='keeps the button only until explicitly switched off, even across a restart' ||
    s.tests.length!==1)) throw Error('selection or runner error')
if (process.argv[3]==='list') {
  console.log('Exact selection confirmed: project-comments.spec.ts:157')
} else {
  const rows = specs.map(s=>{
    const results=s.tests[0].results
    assert.equal(results.length,1)
    const r=results[0]
    assert.equal(r.retry,0)
    return {status:r.status,ms:r.duration, errors:r.errors.map(e=>({
      line:e.location?.line, guard:e.message.includes('console errors / uncaught exceptions in Obsidian'),
      count:e.message.split('[pageerror] illegal access').length-1,
    }))}
  })
  fs.writeFileSync(process.env.TC_RESULTS,JSON.stringify(rows)+'\n')
}
