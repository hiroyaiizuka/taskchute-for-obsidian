
;(() => {
  const proto = (module.exports.default || module.exports).prototype
  const stamp = (what, props={}) => console.log('TRACE822 '+JSON.stringify({at:Date.now(),what,...props}))
  let busy = 0, n = 0
  for (const key of ['loadData','saveSettings']) {
    const fn=proto[key]
    proto[key]=async function(...args) {
      const save=key==='saveSettings'
      const id=++n
      if(save) window.lev822Busy=++busy
      const props=()=>({id,busy,pc:this.settings?.projectCommentsEnabled, reminder:this.settings?.defaultReminderMinutes})
      const callers = save ? new Error().stack.split("\n").slice(2).filter(s=>s.includes("plugin:taskchute-plus")||s.includes("flushRememberedFolderNames")).slice(0,5).map(s=>s.trim()) : undefined
      stamp(key+' begin',{...props(),callers})
      try {
        const work=fn.apply(this,args)
        if(save && this.settings?.projectCommentsEnabled === false && window.lev822AtSave && !document.body.classList.contains('is-phone') && !sessionStorage.lev822Triggered) {
          sessionStorage.lev822Triggered="1"
          stamp("emulate during save",props())
          this.app.emulateMobile(true)
        }
        const result = await work
        if(!save) stamp("loaded",{pc:result?.projectCommentsEnabled,reminder:result?.defaultReminderMinutes})
        return result
      } finally {
        if(save) window.lev822Busy=--busy
        stamp(key+' end',props())
      }
    }
  }
  window.addEventListener('beforeunload',()=>stamp("beforeunload",{busy}))
  window.addEventListener('error',e=>stamp("error",{message:e.message.slice(0,70),busy,stack:e.error?.stack?.split('\n').slice(0,5)}))
  window.addEventListener('unhandledrejection',e=>stamp("rejection",{busy,stack:e.reason?.stack?.split('\n').slice(0,5)}))
})()
