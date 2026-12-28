import fs from "node:fs"
import path from "node:path"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, enableAiTasks, openTaskChute } from "../../helpers/aiTask"
import { writeFakeAgent } from "../../helpers/fakeAgent"
import { launchObsidian } from "../../obsidian/launch"

const project="TaskChute/Projects/Course site.md"
const note="---\nstatus: todo\n---\n"
const existing="## Log\n- [[2026-01-05]]\n    - 💬 18:10 Opens on 1/31\n    - 💬 18:15 Outline ready\n"
const settings=".obsidian/plugins/taskchute-plus/data.json"
const button=".project-screen-frame > .taskchute-day-comments-button"
const panel=".project-screen-frame > .taskchute-day-comments-window"
for(const [version,mode] of [["release","today"],["head","today"],["head","project"]]){
  const label=version+"-"+mode
  const today=mode==="today"
  const setting=today?"dayCommentsEnabled":"projectCommentsEnabled"
  const state=(v:boolean)=>({m:37,d:today?v:true,...(version==="head"?{p:today?true:v}:{})})
  test("window comparison "+label,async({home},info)=>{
    const root=process.env.TCROOT, obsidianExecutable=process.env.TASKCHUTE_E2E_OBSIDIAN
    if(!root||!home||!obsidianExecutable)throw Error("isolated Linux runner required")
    process.env.TASKCHUTE_E2E_PLUGIN_DIR=path.join(root,version)
    const body=note+existing
    const seedVault:Record<string,string>={[project]:body}
    seedVault[settings]=JSON.stringify({...(version==="head"?{projectCommentsEnabled:today}:{}),dayCommentsEnabled:!today,defaultReminderMinutes:37})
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
    async function observe(p:typeof page,turn:number){
      const cdp=await p.context().newCDPSession(p)
      const contexts=new Map<number,boolean>()
      cdp.on("Runtime.executionContextCreated",({context:c})=>{
        contexts.set(c.id,c.auxData?.isDefault===true)
      })
      cdp.on("Runtime.executionContextDestroyed",({executionContextId:id})=>{
        event("destroy",{turn,id,mainWorld:contexts.get(id)})
        contexts.delete(id)
      })
      cdp.on("Runtime.executionContextsCleared",()=>{event("cleared",{turn});contexts.clear()})
      cdp.on("Runtime.exceptionThrown",({timestamp,exceptionDetails:d})=>{
        const id=d.executionContextId
        event("thrown",{turn,timestamp,id,mainWorld:id===undefined?undefined:contexts.get(id),
          illegal:(d.exception?.description??d.text).includes("illegal access"),
          plugin:d.stackTrace?.callFrames.some(f=>f.url.includes("plugin:taskchute-plus")),
          frames:d.stackTrace?.callFrames.length})
      })
      p.on("console",msg=>{
        const m=/^tc263:(trustedClose|beforeunload|pagehide|error|unhandledrejection):([0-9.]+)$/.exec(msg.text())
        if(m)event(m[1],{turn,at:Number(m[2])})
        if(turn && msg.type()==="error")event("popupConsoleError",{turn})
      })
      await cdp.send("Runtime.enable")
      await p.evaluate(()=>{
        for(const key of ["beforeunload","pagehide","error","unhandledrejection"]){
          window.addEventListener(key,()=>console.info("tc263:"+key+":"+(performance.timeOrigin+performance.now())),true)
        }
        return {doc:performance.timeOrigin,screen:[screen.width,screen.height]}
      }).then(doc=>event("observing",{turn,...doc}))
    }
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
      const prefs=await popout
      if(!prefs)throw Error("setting popout missing")
      await prefs.waitForLoadState()
      await observe(prefs,seq)
      const row=(name:string)=>prefs.locator(".setting-item").filter({has:prefs.getByText(name,{exact:true})})
      step("advanced")
      await row("Advanced settings").click()
      const target=row(today?"Comments for the day":"Show comments in the project list").locator(".checkbox-container")
      await expect(target).toBeVisible()
      step("click")
      await target.click()
      step("clicked")
      await expect.poll(()=>page.evaluate(([id,field])=>{
        const p=window.app.plugins.plugins[id] as any
        return p.settings[field]
      },[PLUGIN_ID,setting] as const)).toBe(value)
      step("inMemory")
      if(value)await expect(target).toHaveClass(/is-enabled/)
      else await expect(target).not.toHaveClass(/is-enabled/)
      await expect(page.locator(button)).toHaveJSProperty("hidden",!today&&!value)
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
      {
        const close=prefs.locator([
          ".titlebar-button.mod-close:visible",
          ".titlebar .mod-close:visible",
          '.titlebar [aria-label="Close window" i]:visible',
          '.titlebar [aria-label="Close" i]:visible'
        ].join(","))
        const buttons=await close.evaluateAll(elements=>elements.map(el=>{
          const rect=el.getBoundingClientRect()
          const hit=document.elementFromPoint(rect.x+rect.width/2,rect.y+rect.height/2)
          return {
            width:rect.width,height:rect.height,top:rect.top,right:innerWidth-rect.right,
            hit:!!hit && el.contains(hit),
            titlebar:!!el.closest(".titlebar, .titlebar-button-container"),
            enabled:!el.matches(':disabled,[aria-disabled="true"]'),
            glyph:!!el.querySelector("svg") || el.textContent?.trim()==="×",
          }
        }))
        event("closeCandidates",{buttons})
        expect(buttons).toHaveLength(1)
        const b=buttons[0]
        expect(b.titlebar && b.enabled && b.hit && b.glyph && b.top>=0 && b.top<32 && b.right>=0 && b.right<24).toBe(true)
        expect(await close.isEnabled()).toBe(true)
        expect(await close.isVisible()).toBe(true)
        await close.evaluate(el=>el.addEventListener("click",e=>{
          if(e.isTrusted)console.info("tc263:trustedClose:"+(performance.timeOrigin+performance.now()))
        },{once:true,capture:true}))
        event("clickClose")
        await close.click()
        event("clickReturned")
      }
      step("closeCalled")
      await expect.poll(()=>prefs.isClosed()).toBe(true)
      expect(r.steps.some((e:any)=>e.name==="popupClosed" && e.turn===seq)).toBe(true)
      event("pages",{remaining:page.context().pages().length})
      step("closed")
      r.reads.push(disk())
    }
    try{
      await observe(page,0)
      r.startPages=page.context().pages().length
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
          const frame=new Error().stack?.split("\n").slice(2).map(l=>l.match(/plugin:taskchute-plus:(\d+):(\d+)/)?.slice(1).map(Number)).find(Boolean)
          mark("save",{...values(),frame})
          try{const result=await save.apply(this,args);mark("saved",values());return result}
          catch(error){mark("saveFailed");throw error}
        }
        return values()
      },[PLUGIN_ID,button] as const)
      await change(true)
      step("draft")
      await toggle.click()
      await input.fill("Draft")
      const texts=page.locator(panel).locator(".taskchute-comment-text")
      await expect(texts).toHaveText(["Opens on 1/31","Outline ready"])
      r.firstPosts=2
      await change(false)
      if(!today){
        await expect(toggle).toBeHidden()
        await expect(page.locator(panel)).toHaveCount(0)
        r.hidden=true
      }else{
        r.todayAfterOff=await page.locator(panel).getByText("Today",{exact:true}).count()
      }
      await change(true)
      step("verify")
      if(!today)await toggle.click()
      await expect(input).toHaveValue("Draft")
      r.draft=true
      await expect(texts).toHaveText(["Opens on 1/31","Outline ready"])
      r.posts=2
      await input.fill("Draft continued")
      await expect(input).toHaveValue("Draft continued")
      r.nextInput=true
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
      step("teardown")
      await obsidian.close()
      event("teardown.return")
      r.errors=obsidian.errors.length
      r.illegal=obsidian.errors.filter(e=>e.includes("illegal access")).length
      fs.writeFileSync("evidence/"+label+".json",JSON.stringify(r,null,2))
    }
    expect.soft([r.errors,r.popupErrors]).toEqual([0,0])
    expect.soft(r.note).toBe(true)
    if(today)expect.soft(r.todayAfterOff).toBe(0)
    expect.soft(r.base).toEqual(state(false))
    const states=[true,false,true].map(state)
    expect.soft(r.events.filter((e:any)=>["error","rejection","saveFailed","set.failed"].includes(e.name))).toEqual([])
    expect.soft(r.steps.filter((e:any)=>["pageerror","thrown","error","unhandledrejection","popupConsoleError"].includes(e.name))).toEqual([])
    expect.soft(r.steps.filter((e:any)=>e.name==="trustedClose").map((e:any)=>e.seq)).toEqual([1,2,3])
    expect.soft(r.steps.filter((e:any)=>e.name==="pages").map((e:any)=>e.remaining)).toEqual([1,1,1])
    expect.soft(r.events.filter((e:any)=>e.name==="set.done"&&e.kind===setting).map((e:any)=>e.seq)).toEqual([1,2,3])
    expect.soft(r.reads).toEqual(states)
    expect.soft([r.end.live,r.end.read,r.disk]).toEqual(Array(3).fill(states.at(-1)))
  })
}
