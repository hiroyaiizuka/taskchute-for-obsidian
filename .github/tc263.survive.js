
;globalThis.tc263Install = (plugin,paths,mark)=>{
  const w=globalThis
  const first=w.tc263Mode==="held" && !w.tcOld
  w.tcOld??=paths
  const group=paths.getGroupFolderPath
  paths.getGroupFolderPath=function(kind){
    const result=group.call(this,kind)
    if(kind==="review")mark("use",{target:result})
    return result
  }
  const ensure=paths.ensureFolderExists
  paths.ensureFolderExists=async function(dir){
    if(/^TaskChute\/Reviews?$/.test(dir))mark("ensure",{dir,exists:!!plugin.app.vault.getAbstractFileByPath(dir)})
    const result=await ensure.call(this,dir)
    if(/^TaskChute\/Reviews?$/.test(dir))mark("ensured",{dir,exists:!!plugin.app.vault.getAbstractFileByPath(dir)})
    return result
  }
  let unblock
  const gate=new Promise(resolve=>{unblock=resolve})
  let hold=first
  const flush=paths.flushRememberedFolderNames
  paths.flushRememberedFolderNames=async function(...args){
    if(hold){
      hold=false
      w.tcRelease=unblock
      mark("held")
      await gate
    }
    const result=await flush.apply(this,args)
    mark("flushed",{old:this===w.tcOld,leaving:this.leaving,dirty:this.unsavedFolderNames})
    return result
  }
}
