import fs from "node:fs"
import path from "node:path"
import { expect, test } from "../../fixtures"
import { launchObsidian } from "../../obsidian/tc263-launch"
import { PLUGIN_ID } from "../../obsidian/paths"
const data=".obsidian/plugins/taskchute-plus/data.json"
const one="TaskChute/Review/One.md",other="TaskChute/Reviews/Other.md",renamed="TaskChute/Reviews/One.md"
const body="Sample review\n"
const key="tc266.input"
const initial={defaultReminderMinutes:37,dayCommentsEnabled:true,folderNames:{task:"Tasks",log:"Logs",project:"Projects",goal:"Goals"}}
for(const version of ["base"])for(const mode of ["late","both","manual"]){
  const label=version+"-"+mode
  test("surviving window "+label,async({home},info)=>{
    const root=process.env.TCROOT,obsidianExecutable=process.env.TASKCHUTE_E2E_OBSIDIAN
    if(!home||!root||!obsidianExecutable)throw Error("isolated Linux runner required")
    const r:any={label,errors:0,otherErrors:0}
    const raw=async(stage:string,seed:string,notes:Record<string,string>)=>{
      r.stage=stage
      const homeDir=path.join(home,stage)
      fs.mkdirSync(homeDir,{recursive:true})
      process.env.TASKCHUTE_E2E_PLUGIN_DIR=path.join(root,version+"-"+stage)
      const app=await launchObsidian({home:homeDir,workDir:info.outputPath(stage),language:"en",obsidianExecutable,
        ldLibraryPath:process.env.TASKCHUTE_E2E_LD_LIBRARY_PATH??"",appAsar:process.env.TASKCHUTE_E2E_APP_ASAR??"",
        seedVault:{[data]:seed,...notes}})
      const {page,vaultDir}=app
      page.on("pageerror",e=>(r.mainErrors??=[]).push({ms:Date.now(),illegal:e.message==="illegal access",stage:r.stage}))
      const read=()=>fs.readFileSync(path.join(vaultDir,data),"utf8")
      const values=(s:any)=>({m:s.defaultReminderMinutes,d:s.dayCommentsEnabled,name:s.folderNames?.review})
      const snap=async()=>({
        ...await page.evaluate(async id=>{
          const p=window.app.plugins.plugins[id] as any
          const v=(s:any)=>({m:s.defaultReminderMinutes,d:s.dayCommentsEnabled,name:s.folderNames?.review})
          return {doc:performance.timeOrigin,live:v(p.settings),read:v(await p.loadData()),leaving:p.pathManager.leaving,dirty:p.pathManager.unsavedFolderNames}
        },PLUGIN_ID),
        disk:values(JSON.parse(read())),folders:["Review","Reviews"].filter(name=>fs.existsSync(path.join(vaultDir,"TaskChute",name)))
      })
      const event=async(name:string)=>page.waitForFunction(([k,n])=>(localStorage.getItem(k)||"").split("\n").filter(Boolean).some(l=>{
        const row=JSON.parse(l);return row.doc===performance.timeOrigin&&row.event===n
      }),[key,name],{timeout:10000})
      try{
        if(stage==="held"){
          await event("held")
          r.oldDoc=await page.evaluate(()=>{
            window.dispatchEvent(new Event("beforeunload"))
            return performance.timeOrigin
          })
          await page.keyboard.press("Shift")
          await page.evaluate(()=>(window as any).tcRelease())
          await event("flushed")
          r.survived=await snap()
          if(mode==="manual"){
            r.stage="manual change"
            const pop=page.context().waitForEvent("page")
            await page.evaluate(id=>{window.app.setting.open();window.app.setting.openTabById(id)},PLUGIN_ID)
            const prefs=await pop
            prefs.on("pageerror",()=>r.otherErrors++)
            const row=(name:string)=>prefs.locator(".setting-item").filter({has:prefs.getByText(name,{exact:true})})
            await row("Advanced settings").click()
            const input=row("Default reminder time (minutes)").locator("input")
            await expect(input).toHaveValue("37")
            await input.fill("42")
            await input.press("Tab")
            await page.waitForFunction(k=>(localStorage.getItem(k)||"").split("\n").filter(Boolean).some(l=>{
              const e=JSON.parse(l);return e.event==="saveData.end"&&e.m===42
            }),key,{timeout:10000})
            await expect(input).toHaveValue("42")
            const closed=prefs.waitForEvent("close")
            await page.evaluate(()=>window.app.setting.close())
            await closed
            r.manual=await snap()
            const prior=read()
            r.stage="pageshow"
            r.show=await page.evaluate(id=>{
              const pm=(window.app.plugins.plugins[id] as any).pathManager
              const us=Math.round((performance.timeOrigin+performance.now())*1000)
              window.dispatchEvent(new Event("pageshow"))
              return {us,pending:pm.flushTimer!==null}
            },PLUGIN_ID)
            if(r.show.pending)await page.waitForFunction(([k,time])=>(localStorage.getItem(k)||"").split("\n").filter(Boolean).some(l=>{
              const e=JSON.parse(l);return e.event==="flushed"&&e.us>time
            }),[key,r.show.us] as const,{timeout:10000})
            r.afterShow=await snap()
            r.sameFile=prior===read()
            r.stage="reenable"
            r.reenable=await page.evaluate(async id=>{
              const plugins=window.app.plugins as any
              const old=plugins.plugins[id].pathManager
              const us=Math.round((performance.timeOrigin+performance.now())*1000)
              await plugins.disablePlugin(id)
              await plugins.enablePlugin(id)
              await old.flushRememberedFolderNames()
              return {us,disposed:old.disposed,newInstance:old!==plugins.plugins[id].pathManager}
            },PLUGIN_ID)
            await page.waitForFunction(k=>(localStorage.getItem(k)||"").split("\n").filter(Boolean).some(l=>{
              const e=JSON.parse(l);return e.event==="flushed"&&e.old===false
            }),key,{timeout:10000})
            r.enabled=await snap()
          }
        }else{
          await event("flushed")
          r.next=await snap()
          if(mode==="late"){
            r.restored=await page.evaluate(async([id,content])=>{
              const p=window.app.plugins.plugins[id] as any
              const v=window.app.vault
              if(!v.getAbstractFileByPath("TaskChute/Review"))await v.createFolder("TaskChute/Review")
              await v.create("TaskChute/Review/One.md",content)
              return p.pathManager.getReviewDataPath()
            },[PLUGIN_ID,body])
            notes[one]=body
            r.afterArrival=await snap()
          }
        }
      }finally{
        const trace=await page.evaluate(k=>localStorage.getItem(k),key).catch(()=>null)
        if(trace){
          fs.writeFileSync("evidence/"+label+"-"+stage+".jsonl",trace)
          const rows=trace.trim().split("\n").map(l=>JSON.parse(l))
          r[stage+"Writes"]=rows.filter(e=>e.event==="saveData").map(e=>({us:e.us,folder:e.inFlush,m:e.m,review:e.review}))
          r[stage+"Dirs"]=rows.filter(e=>e.event==="ensure")
          if(stage==="held")r.input=rows.some(e=>e.event==="keydown"&&e.trusted)
        }
        await app.close()
        r.errors+=app.errors.length
        r[stage+"Notes"]=Object.entries(notes).every(([name,text])=>fs.readFileSync(path.join(vaultDir,name),"utf8")===text)
        r[stage+"End"]=values(JSON.parse(read()))
      }
      return read()
    }
    try{
      const seed=await raw("held",JSON.stringify(initial),{[one]:body})
      if(mode!=="manual"){
        const notes:Record<string,string>=mode==="late"?{}:mode==="renamed"?{[renamed]:body}:{[one]:body}
        if(mode==="both")notes[other]="Another review\n"
        await raw("next",seed,notes)
      }
      r.stage="sampled"
    }finally{
      fs.writeFileSync("evidence/"+label+".json",JSON.stringify(r,null,2))
    }
    expect.soft([r.errors,r.otherErrors]).toEqual([0,0])
    expect.soft([r.input,r.heldNotes]).toEqual([true,true])
    expect.soft(r.oldDoc).toBe(r.survived.doc)
    expect.soft(r.survived.live).toEqual({m:37,d:true,name:"Review"})
    expect.soft(r.heldWrites.filter((e:any)=>e.folder&&(!r.show||e.us<r.show.us))).toHaveLength(0)
    if(mode==="manual"){
      const expected={m:42,d:true,name:"Review"}
      for(const state of [r.manual,r.afterShow,r.enabled])expect.soft(state).toMatchObject({live:expected,disk:expected,read:expected})
      expect.soft(r.reenable).toMatchObject({disposed:true,newInstance:true})
      expect.soft(r.heldWrites.filter((e:any)=>e.us>=r.show.us)).toHaveLength(0)
      expect.soft(r.heldWrites.filter((e:any)=>!e.folder)).toHaveLength(1)
    }else{
      expect.soft(r.nextNotes).toBe(true)
      const intended=mode==="renamed"?"Reviews":"Review"
      expect.soft(r.nextDirs.map((e:any)=>e.dir)).toEqual(["TaskChute/"+intended])
      expect.soft(r.next.folders).toEqual(mode==="both"?["Review","Reviews"]:[intended])
      expect.soft(r.next.live).toMatchObject({m:37,d:true})
      if(mode==="late")expect.soft(r.restored).toBe("TaskChute/Review")
      else expect.soft(r.next.disk.name).toBe(intended)
    }
  })
}
