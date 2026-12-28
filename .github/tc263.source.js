
// Only the plugin's own settings methods. Keep the returned promise rejected on failure.
;(() => {
  const proto=(module.exports.default || module.exports).prototype
  const load=proto.onload
  proto.onload=function(...args) {
    const add=this.addSettingTab
    this.addSettingTab=function(tab) {
      const set=tab.setControlValue, hide=tab.hide
      tab.setControlValue=async function(...params) {
        const mark=globalThis.tcMark
        const seq=globalThis.tcSeq
        const kind=["dayCommentsEnabled","projectCommentsEnabled"].includes(params[0])?params[0]:"other"
        mark?.("set.start",{seq,kind})
        try{
          const result=await set.apply(this,params)
          mark?.("set.done",{seq,kind})
          return result
        }catch(e){mark?.("set.failed",{seq,kind});throw e}
      }
      tab.hide=function(...params) {
        globalThis.tcMark?.("hide.start")
        try{return hide.apply(this,params)}
        finally{globalThis.tcMark?.("hide.return")}
      }
      return add.call(this,tab)
    }
    return load.apply(this,args)
  }
})()
