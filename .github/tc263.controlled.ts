import fs from "node:fs"
import path from "node:path"
import { spawn } from "node:child_process"
import { test, expect } from "../../fixtures"
import { launchObsidian, type ObsidianSession } from "../../obsidian/tc263-launch"
import { PLUGIN_ID } from "../../obsidian/paths"

const data = ".obsidian/plugins/taskchute-plus/data.json"
const project = "TaskChute/Projects/Course site.md"
const review = "TaskChute/Review/One.md"
const key = "tc266.input"
const cases = ["direct-heldKey","timer-heldKey","direct-reclick","timer-reclick"].map(mode=>({version:"trial",mode}))
for(const {version,mode} of cases) {
  const controlled=true,phone=true
  const label = version+"-"+mode
  test("controlled exit "+label, async ({home},info)=>{
    const root=process.env.TCROOT
    const obsidianExecutable=process.env.TASKCHUTE_E2E_OBSIDIAN
    if(!home || !root || !obsidianExecutable) throw Error("isolated runner required")
    process.env.TASKCHUTE_E2E_PLUGIN_DIR=path.join(root,controlled?label:version)
    const seed={defaultReminderMinutes:37,dayCommentsEnabled:true}
    const notes={[project]:"---\nstatus: todo\n---\n",[review]:"Sample review\n"}
    const workDir=info.outputPath("run")
    const prefix="evidence/"+label
    const target=path.join(workDir,"vault",data)
    const fd=fs.openSync(prefix+".events","wx")
    const watcher=spawn("./tmp/observe",[target],{stdio:["pipe",fd,"inherit"]})
    fs.closeSync(fd)
    const stopped=new Promise(resolve=>{
      watcher.on("error",()=>resolve("start error"))
      watcher.on("close",code=>resolve(code))
    })
    const r:Record<string,any>={label,stage:"launch",popupErrors:0,popupIllegal:0}
    const disk=()=>{
      try {
        const s=JSON.parse(fs.readFileSync(target,"utf8"))
        return {m:s.defaultReminderMinutes,day:s.dayCommentsEnabled,pc:s.projectCommentsEnabled,review:s.folderNames?.review==="Review"}
      } catch {return "unreadable"}
    }
    const checkNotes=()=>Object.entries(notes).map(([name,body])=>{
      const f=path.join(workDir,"vault",name)
      return fs.existsSync(f)&&fs.readFileSync(f,"utf8")===body
    })
    let session:ObsidianSession|undefined
    try {
      session=await launchObsidian({
        home,workDir,language:"en",obsidianExecutable,
        ldLibraryPath:process.env.TASKCHUTE_E2E_LD_LIBRARY_PATH??"",
        appAsar:process.env.TASKCHUTE_E2E_APP_ASAR??"",
        seedVault:{...notes,[data]:JSON.stringify(seed)},
      })
      const {page}=session
      const snapshot=async()=>({
        ...await page.evaluate(async id=>{
          const p=window.app.plugins.plugins[id] as any
          const values=(s:any)=>({m:s?.defaultReminderMinutes,day:s?.dayCommentsEnabled,pc:s?.projectCommentsEnabled,review:s?.folderNames?.review==="Review"})
          return {doc:performance.timeOrigin,live:values(p.settings),reread:values(await p.loadData())}
        },PLUGIN_ID),disk:disk(),notes:checkNotes()
      })
      if(phone) {
        r.stage="switch"
        await page.setViewportSize({width:390,height:844})
        if(controlled){
          r.stage="await controlled hold"
          await page.waitForFunction(k=>(localStorage.getItem(k)||"").split("\n").filter(Boolean).some(line=>{
            const e=JSON.parse(line)
            return e.doc===performance.timeOrigin && e.event==="held"
          }),key,{timeout:10000})
        }
        if(mode.endsWith("heldKey")) await page.keyboard.down("Shift")
        if(mode.endsWith("reclick")) await page.mouse.click(220,275)
        const switching=page.evaluate(()=>{
          const doc=performance.timeOrigin
          if((globalThis as any).tc263Install) localStorage.setItem("tc263.switched","1")
          const us=Math.round((performance.timeOrigin+performance.now())*1000)
          ;(window.app as any).emulateMobile(true)
          return {doc,us}
        })
        const burst=async()=>{
          r.sent=0
          if(mode.endsWith("heldKey")){
            for(let i=0;i<12;i++){await page.keyboard.down("Shift");r.sent++}
            await page.keyboard.up("Shift")
          } else if(mode.endsWith("reclick")){
            for(let i=0;i<3;i++){await page.mouse.click(220,275);r.sent++}
          }
        }
        const [sw,input]=await Promise.allSettled([switching,burst()])
        if(sw.status==="fulfilled"){
          r.switchUs=sw.value.us
          r.switchDoc=sw.value.doc
        }
        r.operation=[sw.status,input.status]
        await expect(page.locator("body")).toHaveClass(/is-phone/)
      }
      r.stage="layout"
      await page.waitForFunction(id=>window.app?.workspace?.layoutReady && !!(window.app.plugins.plugins[id] as any)?.settings,PLUGIN_ID)
      r.stage="folder and migration completion"
      // Synchronize to a completed read or save in this document, without injecting any delay.
      await page.waitForFunction(({key,migrate})=>(localStorage.getItem(key)||"").split("\n").filter(Boolean).some(line=>{
        const row=JSON.parse(line)
        return row.doc===performance.timeOrigin && ["saveData.end","loadData.end"].includes(row.event)
          && row.review && (!migrate || row.pc===true)
      }),{key,migrate:false},{timeout:10000})
      r.initial=await snapshot()
      r.stage="sampled"
    } finally {
      try {
        if(session){
          const raw=await session.page.evaluate(k=>localStorage.getItem(k),key).catch(()=>null)
          if(raw) {
            fs.writeFileSync(prefix+".jsonl",raw)
            const rows=raw.trim().split("\n").map(line=>JSON.parse(line))
            r.docs=[...new Set(rows.map(e=>e.doc))]
            const lines=fs.readFileSync(path.join(root,version,"main.js"),"utf8").split("\n")
            r.callSites=rows.filter(e=>e.frame).map(({doc,id,frame:[line,col]})=>{
              const nearby=lines[line-1]?.slice(Math.max(0,col-181),col+25)||""
              return {doc,id,line,col,assignProject:/\.projectCommentsEnabled\s*=[^=]/.test(nearby),save:nearby.includes("saveSettings")}
            })
            const old=rows.filter(e=>e.doc===r.switchDoc)
            const exit=old.findIndex(e=>e.event==="beforeunload")
            const hide=old.findIndex(e=>e.event==="pagehide")
            r.bounds=[exit,hide]
            if(exit>=0&&hide>exit){
              const between=old.slice(exit+1,hide)
              r.release=between.find(e=>e.event==="released")
              r.hide=old[hide]
              r.newComment=between.filter(e=>e.event==="saveSettings"&&!e.inFlush&&e.pc===true).length
              r.inputs=between.filter(e=>e.trusted&&["pointerdown","keydown"].includes(e.event)).length
              r.newFolder=between.filter(e=>e.event==="saveSettings"&&e.inFlush).length
              r.newWrite=between.filter(e=>e.event==="saveData").length
            }
          }
          if(r.stage!=="sampled") r.lastLive=await session.page.evaluate(id=>{
            const s=(window.app.plugins.plugins[id] as any)?.settings
            return {m:s?.defaultReminderMinutes,day:s?.dayCommentsEnabled,pc:s?.projectCommentsEnabled,review:s?.folderNames?.review==="Review"}
          },PLUGIN_ID).catch(()=>"unavailable")
          await session.close()
          r.errors=session.errors.length
          r.illegal=session.errors.filter(e=>e.includes("illegal access")).length
          r.invalid=session.errors.filter(e=>e.includes("Unexpected end")).length
        }
      } finally {
        watcher.stdin.end()
        r.watch=await stopped
        r.disk=disk()
        r.notes=checkNotes()
        fs.writeFileSync(prefix+".json",JSON.stringify(r,null,2))
      }
    }
    const state={m:37,day:true,review:true}
    expect.soft(r.initial).toMatchObject({live:state,reread:state,disk:state,notes:[true,true]})
    expect.soft(r.operation).toEqual(["fulfilled","fulfilled"])
    expect.soft(r.initial.doc).not.toEqual(r.switchDoc)
    expect.soft(r.release).toMatchObject({leaving:true,dirty:true,timer:mode.startsWith("timer")})
    expect.soft(r.inputs).toBeGreaterThan(0)
    expect.soft([r.newFolder,r.newWrite]).toEqual([0,0])
    expect.soft(r.disk).toMatchObject(state)
    expect.soft(r.notes).toEqual([true,true])
    expect.soft([r.errors,r.watch]).toEqual([0,0])
  })
}
