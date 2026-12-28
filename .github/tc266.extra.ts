import fs from "node:fs"
import path from "node:path"
import { expect, test } from "../../fixtures"
import { launchObsidian } from "../../obsidian/launch"
import { PLUGIN_ID } from "../../obsidian/paths"

const data = ".obsidian/plugins/taskchute-plus/data.json"
const notes = { "TaskChute/Review/One.md": "Sample review\n", "TaskChute/Projects/One.md": "---\nstatus: todo\n---\n" }
const settings = { defaultReminderMinutes: 37, dayCommentsEnabled: true }
const key = "tc266.guard"
type Settings = typeof settings & { folderNames?: { review?: string } }

for (const version of ["before","after"]) for (const mode of ["cancel","simulated","manual"]) {
  const label = version+"-"+mode
  test("folder exit "+label, async ({home},info) => {
    const root = process.env.TC266_CANDIDATES
    const obsidianExecutable = process.env.TASKCHUTE_E2E_OBSIDIAN
    if (!root || !home || !obsidianExecutable) throw Error("isolated runner required")
    process.env.TASKCHUTE_E2E_PLUGIN_DIR = path.join(root,version+"-"+(mode === "manual" ? "natural" : "held"))
    const session = await launchObsidian({ workDir: info.outputPath("run"), home, language:"en", obsidianExecutable,
      ldLibraryPath:process.env.TASKCHUTE_E2E_LD_LIBRARY_PATH ?? "", appAsar:process.env.TASKCHUTE_E2E_APP_ASAR ?? "",
      seedVault: {...notes,[data]:JSON.stringify(settings)} })
    const { page,vaultDir } = session
    const file = path.join(vaultDir,data)
    const prefix = "evidence/"+label
    const r: Record<string,unknown> = {label}
    const sample = (s: Settings) => ({minutes:s?.defaultReminderMinutes,today:s?.dayCommentsEnabled,review:s?.folderNames?.review==="Review"})
    const disk = () => sample(JSON.parse(fs.readFileSync(file,"utf8")) as Settings)
    const awaitSave = (minutes:number) => page.waitForFunction(([storage,value]) =>
      (localStorage.getItem(storage) ?? "").trim().split("\n").some(line => {
        if (!line) return false
        const e = JSON.parse(line)
        return e.event==="saveData.end" && e.done && e.minutes===value && e.review
      }),[key,minutes] as const)
    const active = () => page.waitForFunction(id => window.app?.workspace?.layoutReady &&
      !!(window.app.plugins.plugins[id] as any)?.settings, PLUGIN_ID)
    const read = () => page.evaluate(async id => {
      const p = window.app.plugins.plugins[id] as any
      const values = (s: Settings) => ({minutes:s?.defaultReminderMinutes,today:s?.dayCommentsEnabled,review:s?.folderNames?.review==="Review"})
      return { live:values(p.settings), reread:values(await p.loadData()), leaving:p.pathManager.leaving }
    }, PLUGIN_ID)
    const correct = {minutes:37,today:true,review:true}
    const popErrors: string[] = []
    try {
      if (mode !== "manual") {
        await page.waitForFunction(k=>localStorage.getItem(k)?.includes('"event":"held"'),key)
        await page.mouse.click(225,275)
        const origin = await page.evaluate(()=>performance.timeOrigin)
        if (mode === "cancel") {
          const outcome = new Promise<string>((resolve,reject) => {
            page.once("dialog", async d => {
              r.dialog=d.type()
              try { await d.dismiss(); resolve("dismissed") } catch (e) { reject(e) }
            })
            page.on("framenavigated", f=>{if(f===page.mainFrame())resolve("navigated")})
          })
          await page.evaluate(() => {
            window.addEventListener("beforeunload", e=>{e.preventDefault();e.returnValue=true},{once:true})
            window.location.reload()
          })
          r.result = await outcome
          await active()
        } else {
          r.result = await page.evaluate(() => {
            window.addEventListener("beforeunload", e=>e.preventDefault(),{once:true})
            const event = new Event("beforeunload",{cancelable:true})
            window.dispatchEvent(event)
            return event.defaultPrevented ? "synthetic canceled" : "not canceled"
          })
        }
        r.same = await page.evaluate(()=>performance.timeOrigin)===origin
        r.beforeInput = await page.evaluate(id => {
          const p=(window.app.plugins.plugins[id] as any).pathManager
          return {dirty:p.unsavedFolderNames,leaving:p.leaving}
        },PLUGIN_ID)
        await page.evaluate(()=>window.addEventListener("keydown", e=>{(window as any).tcKey=e.isTrusted},{capture:true,once:true}))
        await page.keyboard.press("Shift")
        r.trusted = await page.evaluate(()=>(window as any).tcKey)
        await awaitSave(37)
        r.final = await read()
        expect(r.same).toBe(true)
        if(mode==="cancel") expect(r.dialog).toBe("beforeunload")
        expect(r.trusted).toBe(true)
        if(version==="after") {
          expect(r.beforeInput).toEqual({dirty:true,leaving:true})
          expect(r.final).toMatchObject({leaving:false})
        }
      } else {
        await awaitSave(37)
        r.normal=disk()
        const popout=page.context().waitForEvent("page")
        await page.evaluate(id=>{window.app.setting.open();window.app.setting.openTabById(id)},PLUGIN_ID)
        const prefs=await popout
        prefs.on("pageerror",e=>popErrors.push(e.message==="illegal access"?"illegal":"other"))
        r.popout=prefs!==page
        const row=(name:string)=>prefs.locator(".setting-item").filter({has:prefs.getByText(name,{exact:true})})
        await row("Advanced settings").click()
        const input=row("Default reminder time (minutes)").locator("input")
        await expect(input).toHaveValue("37")
        await input.fill("42")
        await input.press("Tab")
        await awaitSave(42)
        r.changed=disk()
        await input.fill("37")
        await input.press("Tab")
        await page.waitForFunction(k=>{
          const end=(localStorage.getItem(k)??"").trim().split("\n").map(s=>JSON.parse(s)).filter(e=>e.event==="saveData.end"&&e.done)
          return end.at(-1)?.minutes===37 && end.some(e=>e.minutes===42)
        },key)
        await expect(input).toHaveValue("37")
        r.restored=disk()
        const closed=prefs.waitForEvent("close")
        await page.evaluate(()=>window.app.setting.close())
        await closed
        r.closed=prefs.isClosed()
        r.fromMain=await page.evaluate(async id=>{
          const plugin=window.app.plugins.plugins[id] as any
          const before=plugin.pathManager.leaving
          await plugin.saveSettings()
          const s=await plugin.loadData()
          return {before,minutes:s.defaultReminderMinutes,today:s.dayCommentsEnabled}
        },PLUGIN_ID)
        r.cycles=await page.evaluate(async id=>{
          const plugins=window.app.plugins as any
          for(let i=0;i<2;i++){
            await plugins.disablePlugin(id)
            await plugins.enablePlugin(id)
          }
          window.dispatchEvent(new Event("beforeunload"))
          const states=(window as any).tc266Managers.map((p:any)=>({disposed:p.disposed,leaving:p.leaving}))
          window.dispatchEvent(new Event("pageshow"))
          return states
        },PLUGIN_ID)
        await page.setViewportSize({width:390,height:844})
        const states=[]
        for(const mobile of [true,false]){
          const origin=await page.evaluate(()=>performance.timeOrigin)
          await page.evaluate(on=>(window.app as any).emulateMobile(on),mobile)
          await page.waitForFunction(([old,on])=>performance.timeOrigin!==old && document.body?.classList.contains("is-mobile")===on,[origin,mobile] as const)
          await active()
          states.push(await read())
          r.switches=states
        }
        r.final=await read()
        expect(r.normal).toEqual(correct)
        expect(r.changed).toEqual({...correct,minutes:42})
        expect(r.restored).toEqual(correct)
        expect(r.fromMain).toMatchObject({minutes:37,today:true})
        if(version==="after"){
          expect(r.fromMain).toMatchObject({before:false})
          expect(r.cycles).toEqual([{disposed:true,leaving:false},{disposed:true,leaving:false},{disposed:false,leaving:true}])
        }
        for(const state of states) expect(state).toMatchObject({live:correct,reread:correct})
      }
      expect(r.final).toMatchObject({live:correct,reread:correct})
    } finally {
      const rows = await page.evaluate(k=>localStorage.getItem(k),key).catch(()=>null)
      if(rows)fs.writeFileSync(prefix+".jsonl",rows)
      r.notes=Object.entries(notes).every(([name,body])=>fs.readFileSync(path.join(vaultDir,name),"utf8")===body)
      try { r.disk=disk() } catch { r.disk="unreadable" }
      await session.close()
      r.errors=session.errors.length
      r.illegal=session.errors.filter(e=>e.includes("illegal access")).length
      r.popErrors=popErrors
      fs.writeFileSync(prefix+".json",JSON.stringify(r,null,2))
    }
    expect(r.disk).toEqual(correct)
    expect(r.notes).toBe(true)
    expect(r.errors).toBe(0)
    expect(popErrors).toEqual([])
  })
}
