import {test,expect} from "../../fixtures"
import {PLUGIN_ID} from "../../helpers/aiTask"
import fs from "node:fs"
import path from "node:path"
const data = ".obsidian/plugins/taskchute-plus/data.json"
const note="TaskChute/Projects/One.md"
test.describe.configure({timeout:22000})
test.use({seedVault:{[data]:JSON.stringify({defaultReminderMinutes:37,dayCommentsEnabled:true}),[note]:"---\nstatus: todo\n---\n"}})
test.afterEach(async ({obsidian},info)=>{
  const rows=obsidian.consoleLines.filter(x=>x.includes("TRACE822")||x.includes("[pageerror]")||x.includes("failed to read JSON"))
  const msg=info.title+" "+info.repeatEachIndex+"\n"+rows.join("\n")+"\n"
  fs.appendFileSync("evidence/probe.txt",msg)
  console.log(msg)
  const state=JSON.parse(fs.readFileSync(path.join(obsidian.vaultDir,data),"utf8"))
  expect(state.defaultReminderMinutes).toBe(37)
  expect(state.dayCommentsEnabled).toBe(true)
  expect(fs.readFileSync(path.join(obsidian.vaultDir,note),"utf8")).toBe("---\nstatus: todo\n---\n")
})
test("phone at startup",async({obsidian})=>{
  const {page}=obsidian
  if(process.env.LEV822_AT_SAVE!=="yes"){
    await page.setViewportSize({width:390,height:844})
    await page.evaluate(()=>{console.log("TRACE822 emulate normal",Date.now()); (window.app as any).emulateMobile(true)})
  }
  await expect(page.locator("body")).toHaveClass(/is-phone/)
  await page.waitForFunction(id=>window.app?.workspace?.layoutReady && !!(window.app.plugins.plugins[id] as any)?.settings,PLUGIN_ID)
  await expect.poll(()=>page.evaluate(id=>(window.app.plugins.plugins[id] as any).settings.defaultReminderMinutes,PLUGIN_ID)).toBe(37)
})
for(const kind of ["click","paint","day","held-open"]){
  test("settings "+kind,async({obsidian})=>{
    const {page}=obsidian
    const mark=(s:string)=>obsidian.consoleLines.push("TRACE822 "+Date.now()+" "+s)
    page.on("pageerror",e=>mark("main error "+e.message))
    const cdp=await page.context().newCDPSession(page)
    cdp.on("Runtime.exceptionThrown",e=>mark("exception "+JSON.stringify(e.exceptionDetails.stackTrace?.callFrames?.slice(0,6))))
    await cdp.send("Runtime.enable")
    await page.waitForFunction(id=>(window.app.plugins.plugins[id] as any).settings.defaultReminderMinutes===37,PLUGIN_ID)
    mark("ready")
    for(let i=0;i<8;i++){
      const pop=page.context().waitForEvent("page",{timeout:3500})
      mark("open "+i)
      await page.evaluate(id=>{window.app.setting.open();window.app.setting.openTabById(id)},PLUGIN_ID)
      const p=await pop
      await p.waitForLoadState()
      await p.getByText("Advanced settings",{exact:true}).first().click()
      const label=kind==="day"?"Comments for the day":"Show comments in the project list"
      const toggle=p.locator(".setting-item").filter({has:p.getByText(label,{exact:true})}).last().locator(".checkbox-container")
      if(kind!=="no-write"){
        await toggle.click()
        mark("clicked "+i)
        if(kind!=="day")await expect.poll(()=>page.evaluate(id=>(window.app.plugins.plugins[id] as any).settings.projectCommentsEnabled,PLUGIN_ID)).toBe(i%2===0)
      }
      if(kind==="held-open"){
        await expect.poll(()=>page.evaluate(id=>(window.app.plugins.plugins[id] as any).settings.projectCommentsEnabled,PLUGIN_ID)).toBe(true)
        for(let j=0;j<7;j++)await toggle.click()
        await expect.poll(()=>page.evaluate(id=>(window.app.plugins.plugins[id] as any).settings.projectCommentsEnabled,PLUGIN_ID)).toBe(false)
        break
      }
      if(kind==="paint"){
        await page.waitForFunction(()=>(window as any).lev822Busy===0)
        await toggle.evaluate(async el=>{
          await new Promise<void>(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r())))
          await Promise.allSettled(el.getAnimations({subtree:true}).map(a=>a.finished))
        })
        mark("paint "+i)
      }
      mark("close "+i)
      await page.evaluate(()=>window.app.setting.close())
      await expect.poll(()=>p.isClosed()).toBe(true)
      mark("closed "+i)
    }
    await page.evaluate(()=>new Promise<void>(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r()))))
    mark("done")
    await page.waitForFunction(()=>(window as any).lev822Busy===0)
    if(kind!=="day")expect(JSON.parse(fs.readFileSync(path.join(obsidian.vaultDir,data),"utf8")).projectCommentsEnabled).toBe(false)
  })
}

import {openTaskChute} from "../../helpers/aiTask"
test.describe("check relaunch",()=>{
  const previous = {dayCommentsEnabled:true,defaultReminderMinutes:37,folderNames:{task:"Tasks",log:"Logs",review:"Reviews",project:"Projects",goal:"Goals"}}
  test.use({seedVault:{[data]:JSON.stringify(previous),[note]:"---\nstatus: todo\n---\n"}})
  for(const kind of ["unchanged","check-switch","close-tab"]){
    test("check relaunch "+kind,async({obsidian})=>{
      const {page,vaultDir}=obsidian
      const app=path.join(vaultDir,".obsidian/app.json")
      const snapshot=(s:string)=>obsidian.consoleLines.push("TRACE822 "+s+" errors="+obsidian.errors.length+" app="+fs.readFileSync(app,"utf8").slice(0,200))
      snapshot("open")
      const firstErrors=obsidian.errors
      const base=process.env.LEV822_REVISION==="base"
      for (const restart of [false,true]){
        if(restart){
          const active=await page.evaluate(()=>navigator.userActivation.hasBeenActive)
          snapshot("pre-quit "+active)
          snapshot("navigation-ms "+await page.evaluate(()=>Math.round(performance.now())))
          await obsidian.reopen()
          snapshot("reopened old-errors="+firstErrors.length)
          snapshot("error types "+obsidian.errors.map(x=>x.includes("beforeunload")?"beforeunload":x.split("\n")[0].slice(0,100)).join(" "))
        }
        const p=obsidian.page
        await expect.poll(()=>p.evaluate(id=>(window.app.plugins.plugins[id] as any).settings.defaultReminderMinutes,PLUGIN_ID)).toBe(37)
        await openTaskChute(p)
        await p.locator(".taskchute-view-root .drawer-toggle").click()
        await p.locator('.taskchute-view-root .navigation-nav-item[data-section="projects"]').click()
        await p.locator(".project-board-card",{hasText:"One"}).click()
        await expect(p.locator(".project-screen__title")).toHaveText("📁 One")
        await expect(p.locator(".project-screen-frame > .taskchute-day-comments-button")).toHaveJSProperty("hidden",!base)
        if(!restart && kind==="check-switch"){
          const pop=p.context().waitForEvent("page",{timeout:3500})
          await p.evaluate(id=>{window.app.setting.open();window.app.setting.openTabById(id)},PLUGIN_ID)
          const prefs=await pop
          await prefs.waitForLoadState()
          await prefs.getByText("Advanced settings",{exact:true}).first().click()
          const toggle=prefs.locator(".setting-item").filter({has:prefs.getByText("Show comments in the project list",{exact:true})}).locator(".checkbox-container")
          await expect(toggle).toBeVisible()
          await expect(toggle).not.toHaveClass(/is-enabled/)
          await p.evaluate(()=>window.app.setting.close())
          await expect.poll(()=>prefs.isClosed()).toBe(true)
        }
        if(!restart && kind==="close-tab"){
          await p.keyboard.press("Control+w")
          await expect(p.locator(".project-screen__title")).toHaveCount(0)
        }
        snapshot("after project "+restart)
        expect(fs.readFileSync(path.join(vaultDir,data),"utf8")).toBe(JSON.stringify(previous))
        snapshot("data and note match "+(fs.readFileSync(path.join(vaultDir,note),"utf8")==="---\nstatus: todo\n---\n"))
        expect(JSON.parse(fs.readFileSync(app,"utf8")).nativeMenus).toBe(false)
      }
    })
  }
})
