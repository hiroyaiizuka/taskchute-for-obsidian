
// Only in disposable controlled builds. The observer is present in every case.
;globalThis.tc266Install = (plugin, paths, mark) => {
  if (localStorage.getItem("tc266.switched")) return
  const mode=globalThis.tc266Mode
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
      mark("held",{dirty:paths.unsavedFolderNames??paths.hasUnsavedFolderNames?.(),timer:!!fire})
      return gate.then(()=>flush.apply(this,args))
    }
    return flush.apply(this,args)
  }
  window.addEventListener("beforeunload",()=>{leaving=true},true)
  let released=false
  window.addEventListener(key?"keydown":"pointerdown",event=>{
    if(!held||released||!leaving||!event.isTrusted||(key&&!event.repeat))return
    released=true
    mark("released",{leaving:paths.leaving,dirty:paths.unsavedFolderNames??paths.hasUnsavedFolderNames?.(),timer:!!fire})
    if(timer) fire?.()
    else wake()
  },true)
}
