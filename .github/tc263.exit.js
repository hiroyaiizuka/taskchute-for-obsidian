
// Only the phone switch case loads this measurement bundle.
;(() => {
  const proto = (module.exports.default || module.exports).prototype
  const key = "tc263.trace"
  const doc = localStorage.getItem("tc263.switched") ? "new" : "old"
  let seq = 0, inFlush = false
  function mark(event, fields = {}) {
    const events = JSON.parse(localStorage.getItem(key) || "[]")
    events.push({doc, event, ...fields})
    localStorage.setItem(key, JSON.stringify(events))
  }
  const sample = s => ({review:s?.folderNames?.review === "Review",
    reminder:s?.defaultReminderMinutes, day:s?.dayCommentsEnabled, project:s?.projectCommentsEnabled})
  mark("start")
  for (const name of ["beforeunload","pagehide"]) {
    window.addEventListener(name,e=>mark(name,{trusted:e.isTrusted}),true)
  }
  const onload = proto.onload
  proto.onload = function(...args) {
    Object.defineProperty(this,"pathManager",{
      configurable:true,
      set(paths) {
        Object.defineProperty(this,"pathManager",{value:paths,writable:true,configurable:true,enumerable:true})
        const plugin = this
        const flush = paths.flushRememberedFolderNames
        let release
        const gate = doc === "old" && new Promise(resolve=>{release=resolve})
        if (gate) window.addEventListener("beforeunload",()=>release(),{once:true,capture:true})
        paths.flushRememberedFolderNames = function(...params) {
          const start = () => {
            mark("flush",{leaving:this.leaving,disposed:this.disposed,...sample(plugin.settings)})
            inFlush = true
            try { return flush.apply(this,params) } finally { inFlush = false }
          }
          if (!gate) return start()
          mark("held",sample(plugin.settings))
          return gate.then(start)
        }
      },
    })
    return onload.apply(this,args)
  }
  for (const name of ["saveSettings","saveData","loadData"]) {
    const original = proto[name]
    proto[name] = function(...args) {
      const id = ++seq
      const values = () => sample(name === "saveData" ? args[0] : this.settings)
      mark(name,{id,inFlush,...values()})
      return original.apply(this,args).then(value=>{
        mark(name+".end",{id,...(name === "loadData" ? sample(value) : values())})
        return value
      },error=>{mark(name+".error",{id}); throw error})
    }
  }
})()
