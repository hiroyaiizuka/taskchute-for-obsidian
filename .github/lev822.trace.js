
;(() => {
  const proto = (module.exports.default || module.exports).prototype
  const stamp = (what, props={}) => console.log('TRACE822 '+JSON.stringify({at:Date.now(),what,...props}))
  let busy = 0, n = 0
  const fs = require("fs")
  const observe = (plugin) => {
    const file = plugin.app.vault.adapter.basePath + "/.obsidian/plugins/taskchute-plus/data.json"
    if(!fs.existsSync(file)) return "missing"
    const raw=fs.readFileSync(file,"utf8")
    if(!raw.length) return "empty"
    try {
      const state=JSON.parse(raw)
      return [raw.length,state.projectCommentsEnabled,state.defaultReminderMinutes,Object.keys(state.folderNames || {}).length]
    } catch {return "invalid"}
  }
  for (const key of ['loadData','saveSettings']) {
    const fn=proto[key]
    proto[key]=async function(...args) {
      const save=key==='saveSettings'
      const id=++n
      if(save) busy++
      const props=()=>({id,busy,pc:this.settings?.projectCommentsEnabled, disk:observe(this)})
      stamp(key+' begin',props())
      try {
        const work=fn.apply(this,args)
        if(save && this.settings?.projectCommentsEnabled === false && process.env.LEV822_AT_SAVE==='yes' && !document.body.classList.contains('is-phone') && !sessionStorage.lev822Triggered) {
          sessionStorage.lev822Triggered="1"
          stamp("emulate during save",props())
          this.app.emulateMobile(true)
        }
        return await work
      } finally {
        if(save) busy--
        stamp(key+' end',props())
      }
    }
  }
  window.addEventListener('beforeunload',()=>stamp("beforeunload",{busy}))
  window.addEventListener('error',e=>stamp("error",{message:e.message.slice(0,70),busy,stack:e.error?.stack?.split('\n').slice(0,5)}))
  window.addEventListener('unhandledrejection',e=>stamp("rejection",{busy,stack:e.reason?.stack?.split('\n').slice(0,5)}))
})()
