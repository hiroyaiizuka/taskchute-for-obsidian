import fs from "node:fs"
import path from "node:path"
import { spawn } from "node:child_process"
import { test, expect } from "../../fixtures"
import { launchObsidian, type ObsidianSession } from "../../obsidian/tc263-launch"
import { PLUGIN_ID } from "../../obsidian/paths"
import { openTaskChute } from "../../helpers/aiTask"

const data = ".obsidian/plugins/taskchute-plus/data.json"
const project = "TaskChute/Projects/Course site.md"
const review = "TaskChute/Review/One.md"
const texts = ["Opens on 1/31", "Outline ready"]
const log = "## Log\n- [[2026-01-05]]\n    - 💬 18:10 Opens on 1/31\n    - 💬 18:15 Outline ready\n"
const key = "tc266.input"
const cases = [
  ...["before","after","bothBefore","bothAfter"].flatMap(version => ["empty","off","unset","off-phone","unset-phone","held-phone"].map(mode=>({version,mode}))),
  ...["direct-heldKey","timer-heldKey","direct-reclick","timer-reclick"].map(mode=>({version:"guard",mode})),
]
for(const {version,mode} of cases) {
  const projectCase=version!=="guard"
  const empty=mode==="empty"
  const posts=projectCase&&!empty
  const controlled=!projectCase||mode==="held-phone"
  const phone=!projectCase||mode.endsWith("-phone")
  const off = mode.startsWith("off")
  const label = version+"-"+mode
  test("exit comparison "+label, async ({home},info)=>{
    const root=process.env.TC266_CANDIDATES
    const obsidianExecutable=process.env.TASKCHUTE_E2E_OBSIDIAN
    if(!home || !root || !obsidianExecutable) throw Error("isolated runner required")
    process.env.TASKCHUTE_E2E_PLUGIN_DIR=path.join(root,controlled?label:version)
    const seed={defaultReminderMinutes:37,dayCommentsEnabled:true,...(off?{projectCommentsEnabled:false}:{})}
    const notes={[project]:"---\nstatus: todo\n---\n"+(posts?log:""),[review]:"Sample review\n"}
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
      }),{key,migrate:posts&&!off},{timeout:10000})
      if(empty)await page.waitForFunction(id=>(window.app.plugins.plugins[id] as any).settings.projectCommentsEnabled!==undefined,PLUGIN_ID,{timeout:10000})
      r.stage="initial"
      r.initial=await snapshot()
      if(projectCase) {
        r.stage="open project"
        await openTaskChute(page)
        const view=page.locator(".taskchute-view-root")
        await view.locator(".drawer-toggle").click()
        await view.locator('.navigation-nav-item[data-section="projects"]').click()
        await page.locator(".project-board-card",{hasText:"Course site"}).click()
        await expect(page.locator(".project-screen__title")).toHaveText("📁 Course site")
        const button=page.locator(".project-screen-frame > .taskchute-day-comments-button")
        r.stage="button"
        r.hidden=await button.evaluate((el:HTMLElement)=>el.hidden)
        r.visible=await button.isVisible()
        if(off && r.hidden) {
          r.stage="preferences"
          const errorCounts=()=>session!.errors.filter(e=>e.includes("illegal access")).length
          r.atOpen=errorCounts()
          page.context().on("page",p=>p.on("pageerror",err=>{
            r.popupErrors++
            if(err.message.includes("illegal access")) r.popupIllegal++
          }))
          await page.evaluate(id=>{
            window.app.setting.open()
            window.app.setting.openTabById(id)
          },PLUGIN_ID)
          let prefs=page
          const row=(name:string,p=page)=>p.locator(".setting-item").filter({has:p.getByText(name,{exact:true})})
          await expect.poll(async()=>{
            for(const p of page.context().pages()) if(await row("Advanced settings",p).first().isVisible()){
              prefs=p
              return true
            }
            return false
          }).toBe(true)
          await row("Advanced settings",prefs).click()
          const toggle=row("Show comments in the project list",prefs).locator(".checkbox-container")
          r.prefsMinutes=Number(await row("Default reminder time (minutes)",prefs).locator("input").inputValue())
          r.prefsDay=await row("Comments for the day",prefs).locator(".checkbox-container").evaluate(el=>el.classList.contains("is-enabled"))
          r.manualBefore=await toggle.evaluate(el=>el.classList.contains("is-enabled"))
          r.manualUs=await page.evaluate(()=>Math.round((performance.timeOrigin+performance.now())*1000))
          r.stage="toggle"
          await toggle.click()
          await expect(toggle).toHaveClass(/is-enabled/)
          await expect(button).toHaveJSProperty("hidden",false)
          r.manualAfter=true
          await toggle.evaluate(async el=>{
            await new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve())))
            await Promise.all(el.getAnimations({subtree:true}).map(a=>a.finished))
          })
          r.beforeClose=errorCounts()
          await page.evaluate(()=>window.app.setting.close())
          if(prefs!==page) await expect.poll(()=>prefs.isClosed()).toBe(true)
          r.afterClose=errorCounts()
        }
        if(posts){
        r.stage="show posts"
        await button.click()
        const items=page.locator(".project-screen-frame > .taskchute-day-comments-window .taskchute-comment-text")
        await expect(items.first()).toBeVisible()
        r.dayTab=await page.locator(".project-screen-frame > .taskchute-day-comments-window").getByText("Today",{exact:true}).isVisible()
        const seen=await items.allTextContents()
        r.count=seen.length
        r.matches=texts.map(text=>seen.filter(t=>t===text).length)
        r.order=seen.map(t=>texts.indexOf(t))
        }
        r.final=await snapshot()
      }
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
    const check=(obj:any,pc?:boolean)=>{
      const s={m:37,day:true,review:true,...(posts?{pc}:{})}
      expect.soft(obj).toMatchObject({live:s,reread:s,disk:s,notes:[true,true]})
    }
    check(r.initial,posts?!off:undefined)
    if(posts){
      expect.soft([r.hidden,r.visible]).toEqual([off,!off])
      if(off)expect.soft([r.prefsMinutes,r.prefsDay,r.manualBefore,r.manualAfter]).toEqual([37,true,false,true])
      expect.soft(r.dayTab).toBe(true)
      expect.soft([r.count,r.matches,r.order]).toEqual([2,[1,1],[0,1]])
      check(r.final,true)
    }
    if(empty){
      check(r.final)
      expect.soft(r.hidden).toBe(true)
      expect.soft(r.initial.live.pc).toBe(false)
      expect.soft(r.final.live.pc).toBe(false)
      for(const s of [r.initial,r.final]) for(const x of [s.disk,s.reread]) expect.soft(x.pc).not.toBe(true)
    }
    if(phone){
      expect.soft(r.operation).toEqual(["fulfilled","fulfilled"])
      expect.soft(r.switchDoc).toBeDefined()
      expect.soft(r.initial.doc).not.toEqual(r.switchDoc)
      expect.soft(r.docs).toContain(r.initial.doc)
      if(controlled)expect.soft(r.release).toBeDefined()
      if(mode==="held-phone") {
        expect.soft(r.hide?.pc).toBe(true)
        if(["before","bothBefore"].includes(version))expect.soft(r.newComment).toBe(1)
      }
      if(["after","bothAfter"].includes(version))expect.soft(r.newComment).toBe(0)
      expect.soft(r.inputs).toBeDefined()
      if(["guard","bothBefore","bothAfter"].includes(version))expect.soft(r.newFolder).toBe(0)
    }
    expect.soft(r.disk).toMatchObject({m:37,day:true,review:true,...(posts?{pc:true}:{})})
    expect.soft(r.notes).toEqual([true,true])
    expect.soft([r.errors,r.popupErrors,r.watch]).toEqual([0,0,0])
  })
}
