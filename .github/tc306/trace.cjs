// Loaded only by the runner's disposable fixture. Never request script text,
// evaluate paused frames, or serialize a CDP object, exception or scope.
const fs = require('node:fs')
const path = require('node:path')
let trial, launch
function begin(index) {
  trial = index + 1
  launch = 0
}
function log(event, fields = {}) {
  fs.appendFileSync(process.env.TC_TRACE, JSON.stringify({
    trial, launch, us:Math.round(performance.now()*1000), event, ...fields,
  })+'\n')
}
function origin(url='') {
  if (/^plugin:taskchute-plus(?:$|[?#])/.test(url)) return 'plugin:taskchute-plus'
  if (/^app:\/\/obsidian\.md\/[\w.-]+\.js(?:[?#]|$)/.test(url)) return url.slice(6).split(/[?#]/)[0]
  if (/(?:^|\/)app\.js(?:[?#]|$)/.test(url)) return 'app.js'
  if (/^node:[\w/.-]+$/.test(url)) return url
  if (url.startsWith('electron/js2c/')) return 'electron/js2c'
  if (url.startsWith('plugin:')) return 'other-plugin'
  return url ? 'other' : ''
}
function isTarget(object) {
  return object?.value==='illegal access' || /^(?:\w*Error: )?illegal access(?:$|\n)/.test(object?.description || '')
}
async function attach(page) {
  launch++
  const generation=launch
  const mark=(name,fields)=>log(name,{...fields,launch:generation})
  const session = await page.context().newCDPSession(page)
  const frame = f => {
    const {scriptId,lineNumber,columnNumber} = f.location || f
    return {
      fn:/^[\w.$:<> #\[\]-]{1,100}$/.test(f.functionName || '') ? f.functionName : '',
      scriptId, url:origin(f.url), line:lineNumber, column:columnNumber,
    }
  }
  const stack = s => {
    const chain=[]
    for (let part=s;part && chain.length<10;part=part.parent) {
      chain.push({frames:part.callFrames.slice(0,24).map(frame)})
    }
    return chain
  }
  page.context().on('page',popup=>{
    if (popup === page) return
    mark('popup')
    popup.on('close',()=>mark('closed'))
  })
  page.on('pageerror',e=>mark('pageerror',{target:e.message==='illegal access'}))
  session.on('Runtime.exceptionThrown',({exceptionDetails:e})=>{
    mark('thrown',{target:isTarget(e.exception), site:frame(e), chain:stack(e.stackTrace)})
  })
  // Passively collect the browser's ErrorEvent position and the dispatching
  // stack. No Debugger domain, async stack tracking, pausing or cancellation.
  await session.send('Runtime.enable')
  session.on('Runtime.bindingCalled',({name,payload})=>{
    if (name!=='tc306Site') return
    const e=JSON.parse(payload)
    mark('browserError',{target:e.target===true,site:frame(e.site),
      thrown:e.thrown.map(frame), dispatch:e.dispatch.map(frame)})
  })
  await session.send('Runtime.addBinding',{name:'tc306Site'})
  await page.evaluate(()=>{
    const frames = value => typeof value!=='string' ? [] : value.split('\n').slice(1,17).flatMap(line=>{
      const m=/^\s*at (?:(.*?) \()?((?:app:\/\/|plugin:|node:|electron\/|[^\s()]*\.js)[^\s()]*):(\d+):(\d+)\)?$/.exec(line)
      return m ? [{functionName:m[1] || '',url:m[2],lineNumber:Number(m[3]),columnNumber:Number(m[4])}] : []
    })
    window.addEventListener('error',function tc306Error(e) {
      if (!(e instanceof ErrorEvent)) return
      window.tc306Site(JSON.stringify({
        target:e.error==='illegal access' || /^(?:Uncaught )?(?:\w*Error: )?illegal access$/.test(e.message),
        site:{url:e.filename,lineNumber:e.lineno,columnNumber:e.colno},
        thrown:frames(e.error?.stack), dispatch:frames(new Error().stack),
      }))
    },true)
  })
  mark('attached')
}
function outcome(session, assertions) {
  const vault=session.vaultDir
  const settings=JSON.parse(fs.readFileSync(path.join(vault,'.obsidian/plugins/taskchute-plus/data.json'),'utf8'))
  log('outcome',{assertions,enabled:settings.projectCommentsEnabled===true,
    dayOff:settings.dayCommentsEnabled===false, errors:session.errors.length})
}
module.exports={begin,attach,outcome}
