
// Measurement only. Do not gate, reorder or defer the product's work.
;(() => {
  const proto = (module.exports.default || module.exports).prototype
  const key = "tc266.input"
  const doc = performance.timeOrigin
  let plugin, seq = 0, inFlush = false
  const sample = s => ({m:s?.defaultReminderMinutes, day:s?.dayCommentsEnabled,
    pc:s?.projectCommentsEnabled, review:s?.folderNames?.review === "Review", projects:s?.folderNames?.project === "Projects"})
  function mark(event, fields={}) {
    const row={doc,us:Math.round((doc+performance.now())*1000),event,...fields}
    localStorage.setItem(key,(localStorage.getItem(key)||"")+JSON.stringify(row)+"\n")
  }
  function flags() {
    const p=plugin?.pathManager
    return {leaving:p?.leaving,disposed:p?.disposed,dirty:p?.unsavedFolderNames}
  }
  mark("start")
  for(const event of ["beforeunload","pagehide","pageshow","keydown","pointerdown"]) {
    window.addEventListener(event,e=>mark(event,{trusted:e.isTrusted, repeat:e.repeat,...flags(),...sample(plugin?.settings)}),true)
  }
  const onload=proto.onload
  proto.onload=function(...args) {
    plugin=this
    Object.defineProperty(this,"pathManager",{
      configurable:true,
      set(paths) {
        Object.defineProperty(this,"pathManager",{value:paths,writable:true,configurable:true,enumerable:true})
        const flush=paths.flushRememberedFolderNames
        paths.flushRememberedFolderNames=function(...args) {
          mark("flush",{...flags(),...sample(plugin.settings)})
          inFlush=true
          try {return flush.apply(this,args)} finally {inFlush=false}
        }
        globalThis.tc263Install?.(this,paths,mark)
        const dispose=paths.dispose
        paths.dispose=function(...args){ mark("dispose", flags()); return dispose.apply(this,args) }
      },
    })
    return onload.apply(this,args)
  }
  for (const name of ["saveSettings","saveData","loadData"]) {
    const original=proto[name]
    proto[name]=function(...args){
      const id=++seq
      const frame=name==="saveSettings" ? new Error().stack.split("\n").slice(2)
        .map(l=>l.match(/plugin:taskchute-plus:(\d+):(\d+)/)?.slice(1).map(Number)).find(Boolean):undefined
      mark(name,{id,inFlush,frame,...flags(),...sample(name==="saveData"?args[0]:this.settings)})
      const result=original.apply(this,args)
      return result.then(value=>{
        mark(name+".end",{id,...sample(name==="loadData"?value:name==="saveData"?args[0]:this.settings)})
        return value
      },error=>{mark(name+".error",{id});throw error})
    }
  }
})()
