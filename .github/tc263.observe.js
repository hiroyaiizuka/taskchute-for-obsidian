// Trace the plugin's tab methods via its public registration call. No host source, user data or stacks.
;(() => {
  const proto=(module.exports.default || module.exports).prototype
  const load=proto.onload
  proto.onload=function(...args) {
    const add=this.addSettingTab
    this.addSettingTab=function(tab){
      for (const key of ["getSettingDefinitions","hide","setControlValue"]) {
        const run=tab[key]
        tab[key]=function(...params) {
          globalThis.tcMark?.(key+".start")
          try { return run.apply(this,params) }
          finally { globalThis.tcMark?.(key+".return") }
        }
      }
      return add.call(this,tab)
    }
    return load.apply(this,args)
  }
})()
