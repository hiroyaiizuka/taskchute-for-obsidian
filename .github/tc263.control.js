
// Only in disposable controlled builds. The observer is present in every case.
;globalThis.tc263Install = (plugin, paths, mark) => {
  if (localStorage.getItem("tc263.switched")) return
  const mode=globalThis.tc263Mode
  if(mode==="held-phone") {
    const vault=plugin.app.vault
    const read=vault.cachedRead
    const flush=paths.flushRememberedFolderNames
    let checked=false
    paths.flushRememberedFolderNames=async function(...args) {
      const result=await flush.apply(this,args)
      checked=true
      return result
    }
    vault.cachedRead=async function(file,...args) {
      const value=await read.call(this,file,...args)
      if(!checked||file.path!=="TaskChute/Projects/Course site.md") return value
      vault.cachedRead=read
      mark("held")
      await new Promise(resolve=>window.addEventListener("beforeunload",resolve,{once:true,capture:true}))
      mark("released")
      return value
    }
    return
  }
  const timer=mode.startsWith("timer")
  const key=mode.endsWith("heldKey")
  const flush=paths.flushRememberedFolderNames
  let wake, fire, leaving=false
  const gate=new Promise(resolve=>{wake=resolve})
  if(timer){
    // Capture only PathService's own scheduled callback. Keep the direct path held.
    const schedule=paths.scheduleFlush
    paths.scheduleFlush=function(...args){
      const original=window.setTimeout
      window.setTimeout=function(fn,ms,...params){
        const id=original.call(window,fn,ms,...params)
        fire=()=>{window.clearTimeout(id);fn(...params)}
        mark("scheduled",{ms})
        return id
      }
      try {return schedule.apply(this,args)} finally {window.setTimeout=original}
    }
  }
  let held=false
  paths.flushRememberedFolderNames=function(...args) {
    if(!held){
      held=true
      mark("held",{dirty:paths.unsavedFolderNames,timer:!!fire})
      return gate.then(()=>flush.apply(this,args))
    }
    return flush.apply(this,args)
  }
  window.addEventListener("beforeunload",()=>{leaving=true},true)
  let released=false
  window.addEventListener(key?"keydown":"pointerdown",event=>{
    if(!held||released||!leaving||!event.isTrusted||(key&&!event.repeat))return
    released=true
    mark("released",{leaving:paths.leaving,dirty:paths.unsavedFolderNames,timer:!!fire})
    if(timer) fire?.()
    else wake()
  },true)
}
