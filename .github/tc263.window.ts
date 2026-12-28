import fs from "node:fs"
import path from "node:path"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, enableAiTasks, openTaskChute } from "../../helpers/aiTask"
import { writeFakeAgent } from "../../helpers/fakeAgent"
import { launchObsidian } from "../../obsidian/tc263-launch"

const project="TaskChute/Projects/Course site.md"
const note="---\nstatus: todo\n---\n"
const existing="## Log\n- [[2026-01-05]]\n    - 💬 18:10 Opens on 1/31\n    - 💬 18:15 Outline ready\n"
const settings=".obsidian/plugins/taskchute-plus/data.json"
const button=".project-screen-frame > .taskchute-day-comments-button"
const panel=".project-screen-frame > .taskchute-day-comments-window"
for(const version of ["old","synced","head"])for(const mode of ["original1","original2","original3","posted","today","escape"]){
  const label=version+"-"+mode
  test("window comparison "+label,async({home},info)=>{
    const root=process.env.TCROOT, obsidianExecutable=process.env.TASKCHUTE_E2E_OBSIDIAN
    if(!root||!home||!obsidianExecutable)throw Error("isolated Linux runner required")
    process.env.TASKCHUTE_E2E_PLUGIN_DIR=path.join(root,version)
    const posted=mode==="posted",today=mode==="today"
    const body=note+(posted?existing:"")
    const seedVault:Record<string,string>={[project]:body}
    if(posted||today)seedVault[settings]=JSON.stringify({projectCommentsEnabled:today,dayCommentsEnabled:posted,defaultReminderMinutes:37})
    const obsidian=await launchObsidian({workDir:info.outputPath("run"),home,obsidianExecutable,language:"en",
      ldLibraryPath:process.env.TASKCHUTE_E2E_LD_LIBRARY_PATH??"",appAsar:process.env.TASKCHUTE_E2E_APP_ASAR??"",seedVault})
    const {page,vaultDir}=obsidian
    const r:any={label,steps:[],popupErrors:0,reads:[]}
    let stage="start",seq=0
    const event=(name:string,extra={})=>r.steps.push({ms:Date.now(),seq,name,stage,...extra})
    const step=(s:string)=>{stage=s;event(s)}
    const disk=()=>{
      try{
        const s=JSON.parse(fs.readFileSync(path.join(vaultDir,settings),"utf8"))
        return {m:s.defaultReminderMinutes,d:s.dayCommentsEnabled,p:s.projectCommentsEnabled}
      }catch{return null}
    }
    page.on("pageerror",e=>event("pageerror",{illegal:e.message==="illegal access",plugin:e.stack?.includes("plugin:taskchute-plus")}))
    page.context().on("page",p=>{
      const turn=seq
      event("popup",{turn})
      p.on("pageerror",e=>{r.popupErrors++;event("popupError",{turn,illegal:e.message==="illegal access"})})
      p.on("close",()=>event("popupClosed",{turn}))
    })
    const toggle=page.locator(".bot-view").locator(button)
    const input=page.locator(panel).locator("textarea")
    async function change(value:boolean){
      seq++
      step("open")
      const popout=page.context().waitForEvent("page",{timeout:3000}).catch(()=>null)
      await page.evaluate(([id,seq])=>{
        const w=window as any
        w.tcSeq=seq
        w.tcMark("open")
        window.app.setting.open()
        window.app.setting.openTabById(id)
      },[PLUGIN_ID,seq] as const)
      const prefs=(await popout)??page
      await prefs.waitForLoadState()
      const row=(name:string)=>prefs.locator(".setting-item").filter({has:prefs.getByText(name,{exact:true})})
      step("advanced")
      await row("Advanced settings").click()
      const target=row(today?"Comments for the day":"Show comments in the project list").locator(".checkbox-container")
      step("click")
      await target.click()
      step("clicked")
      await expect.poll(()=>page.evaluate(([id,field])=>{
        const p=window.app.plugins.plugins[id] as any
        return p.settings[field]
      },[PLUGIN_ID,today?"dayCommentsEnabled":"projectCommentsEnabled"] as const)).toBe(value)
      step("inMemory")
      if(value)await expect(target).toHaveClass(/is-enabled/)
      else await expect(target).not.toHaveClass(/is-enabled/)
      if(!today)await expect(page.locator(button)).toHaveJSProperty("hidden",!value)
      step("reflected")
      const render=await target.evaluate(async el=>{
        const at=()=>Math.round(performance.timeOrigin+performance.now())
        const start=at()
        await new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve())))
        const animations=el.getAnimations({subtree:true})
        await Promise.all(animations.map(a=>a.finished))
        return {start,end:at(),count:animations.length,focused:el.contains(el.ownerDocument.activeElement)}
      })
      event("rendered",render)
      step("closing")
      if(mode==="escape")await prefs.keyboard.press("Escape")
      else await page.evaluate(()=>{
        const w=window as any
        w.tcMark("close")
        window.app.setting.close()
        w.tcMark("closeReturn")
      })
      step("closeCalled")
      if(prefs!==page)await expect.poll(()=>prefs.isClosed()).toBe(true)
      step("closed")
      r.reads.push(disk())
    }
    try{
      await page.setViewportSize({width:1440,height:900})
      await enableAiTasks(page,writeFakeAgent(home!).cli)
      await openTaskChute(page)
      await page.locator('.taskchute-view-root [data-screen="bots"]').click()
      await page.locator(".bot-view__row",{hasText:"Course site"}).click()
      await expect(toggle).toHaveCount(1)
      if(today)await expect(toggle).toBeVisible()
      else await expect(toggle).toBeHidden()
      r.base=await page.evaluate(([id,button])=>{
        const w=window as any,p=window.app.plugins.plugins[id] as any
        w.tcRows=[]
        const mark=w.tcMark=(name:string,extra={})=>w.tcRows.push({seq:w.tcSeq,ms:performance.timeOrigin+performance.now(),name,...extra})
        const values=()=>({m:p.settings.defaultReminderMinutes,d:p.settings.dayCommentsEnabled,p:p.settings.projectCommentsEnabled})
        window.addEventListener("error",e=>mark("error",{illegal:e.message.includes("illegal access"),plugin:e.error?.stack?.includes("plugin:taskchute-plus")}),true)
        window.addEventListener("unhandledrejection",e=>mark("rejection",{illegal:String(e.reason).includes("illegal access")}))
        const el=document.querySelector(button) as HTMLElement
        new MutationObserver(()=>mark("button",{hidden:el.hidden})).observe(el,{attributes:true,attributeFilter:["hidden"]})
        const save=p.saveSettings
        p.saveSettings=async function(...args:any[]){
          mark("save",values())
          try{const result=await save.apply(this,args);mark("saved",values());return result}
          catch(error){mark("saveFailed");throw error}
        }
        return values()
      },[PLUGIN_ID,button] as const)
      await change(true)
      step("draft")
      await toggle.click()
      await input.fill("Draft")
      await change(false)
      if(today)await expect(page.locator(panel).getByText("Today",{exact:true})).toHaveCount(0)
      else await expect(toggle).toBeHidden()
      await change(true)
      step("verify")
      if(!today)await toggle.click()
      await expect(input).toHaveValue("Draft")
      r.draft=true
      if(today)await expect(page.locator(panel).getByText("Today",{exact:true})).toBeVisible()
      if(posted){
        await expect(page.locator(panel).locator(".taskchute-comment-text")).toHaveText(["Opens on 1/31","Outline ready"])
        r.posts=2
      }
      step("verified")
      r.end=await page.evaluate(async id=>{
        const p=window.app.plugins.plugins[id] as any
        const values=(s:any)=>({m:s.defaultReminderMinutes,d:s.dayCommentsEnabled,p:s.projectCommentsEnabled})
        return {live:values(p.settings),read:values(await p.loadData())}
      },PLUGIN_ID)
    }finally{
      r.stage=stage
      r.events=await page.evaluate(()=>(window as any).tcRows).catch(()=>null)
      r.disk=disk()
      r.note=fs.readFileSync(path.join(vaultDir,project),"utf8")===body
      r.preClose=obsidian.errors.length
      await obsidian.close()
      r.errors=obsidian.errors.length
      r.illegal=obsidian.errors.filter(e=>e.includes("illegal access")).length
      fs.writeFileSync("evidence/"+label+".json",JSON.stringify(r,null,2))
    }
    expect.soft([r.errors,r.popupErrors]).toEqual([0,0])
    expect.soft(r.note).toBe(true)
    const states=[true,false,true].map(v=>({...r.base,[today?"d":"p"]:v}))
    expect.soft(r.reads).toEqual(states)
    expect.soft([r.end.live,r.end.read,r.disk]).toEqual([states[2],states[2],states[2]])
  })
}
