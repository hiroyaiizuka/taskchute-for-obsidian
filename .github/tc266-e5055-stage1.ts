import fs from "node:fs"
import path from "node:path"
import { test, expect } from "../../fixtures"
import { PLUGIN_ID } from "../../obsidian/paths"
import { launchObsidian } from "../../obsidian/tc266-e5055-launch"

const dataFile = ".obsidian/plugins/" + PLUGIN_ID + "/data.json"
const note = "---\nstatus: todo\n---\n"
const scenarios = ["same","added","failed","reload","resume","choice","creation"]

for (const scenario of scenarios) test("stage1 " + scenario, async ({home}, info) => {
  const exe = process.env.TASKCHUTE_E2E_OBSIDIAN
  const out = process.env.TC266_OUTPUT
  if (!home || !exe || !out) throw Error("isolated runner required")
  const emit = (step:string, data:object) => fs.appendFileSync(process.env.TC266_OBSERVATIONS!,
    JSON.stringify({scenario,step,...data})+"\n")
  const slow = scenario !== "choice" && scenario !== "creation"
  const names:Record<string,string> = {task:"Tasks",log:"Logs"}
  if (scenario === "same" || scenario === "choice") names.review = "Reviews"
  const options = {
    workDir:info.outputPath("vault-run"), home, obsidianExecutable:exe, language:"en" as const,
    ldLibraryPath:process.env.TASKCHUTE_E2E_LD_LIBRARY_PATH ?? "",appAsar:process.env.TASKCHUTE_E2E_APP_ASAR ?? "",
    seedVault:{[dataFile]:JSON.stringify({locationMode:"specifiedFolder",specifiedFolder:"Preparation"})},
    beforeRestore(vault:string) {
      const write = (file:string,value:string) => {
        const dest = path.join(vault,file)
        fs.mkdirSync(path.dirname(dest),{recursive:true})
        fs.writeFileSync(dest,value)
      }
      const seed = JSON.parse(fs.readFileSync(path.join(vault,dataFile),"utf8"))
      write(dataFile,JSON.stringify({...seed,folderNames:names,locationMode:"vaultRoot",specifiedFolder:"",
        projectsFolder:scenario === "creation" ? "Work" : "",projectTitlePrefix:"",projectBoardView:"board",
        defaultReminderMinutes:37}))
      write("TaskChute/Tasks/Sample.md","# Sample\n")
      if (scenario !== "creation") write("TaskChute/Project/Course.md",note)
      if (scenario === "choice") write("TaskChute/Projects/Other.md",note)
      if (!slow) write("TaskChute/Logs/sample.txt","sample")
      if (scenario !== "creation") write("TaskChute/Reviews/sample.txt","sample")
      write(".obsidian/plugins/tc-observer/manifest.json",JSON.stringify({
        id:"tc-observer",name:"TC Observer",author:"Test",description:"Disposable",minAppVersion:"1.0.0",version:"1.0.0"}))
      write(".obsidian/plugins/tc-observer/main.js",fs.readFileSync(process.env.TC266_SOURCE!,"utf8").replace("SCENARIO",scenario))
      write(".obsidian/community-plugins.json",JSON.stringify(["tc-observer",PLUGIN_ID]))
    }
  }
  let step = "launch"
  const s = await launchObsidian(options)
  const file = (f:string) => path.join(s.vaultDir,f)
  const disk = () => {
    const data = JSON.parse(fs.readFileSync(file(dataFile),"utf8"))
    return {names:data.folderNames,minutes:data.defaultReminderMinutes}
  }
  const snapshot = async (label:string) => {
    const state = await s.page.evaluate(() => {
      const p = (window as any).proof
      const pm = p?.pm
      return {events:p?.events,doc:p?.doc,prior:p?.prior,live:p?.plugin?.settings.folderNames,
        minutes:p?.plugin?.settings.defaultReminderMinutes,leaving:pm?.leaving,
        waiting:Object.keys(p?.waiting || {}),deferred:!!pm?.startupCheck?.deferred,
        project:pm?.getProjectFolderPath(),ready:window.app.workspace.layoutReady}
    })
    emit(label,{...state,errors:s.errors.length})
    return state
  }
  const popupErrors:string[] = []
  try {
    step = "startup"
    await s.reopen()
    const page = s.page
    const version = await page.evaluate(()=>(window as any).require("electron").ipcRenderer.sendSync("version"))
    const build = fs.readFileSync(file(".obsidian/plugins/"+PLUGIN_ID+"/main.js")).equals(fs.readFileSync("main.js"))
    emit("runtime",{version,build})
    expect(version).toBe("1.13.7")
    expect(build).toBe(true)
    const waitFinish = () => page.waitForFunction(()=>(window as any).proof?.events.some((e:any)=>e.event==="finish"))
    if (slow) {
      step = "first-save"
      await page.waitForFunction(()=> {
        const p=(window as any).proof
        return !!p?.waiting.logs && !!p.waiting.save
      })
      const held = await snapshot("first-held")
      expect(held.events.filter((e:any)=>e.event==="saveData")).toHaveLength(1)
      await page.evaluate(()=>(window as any).proof.waiting.logs())
      step = "join"
      await page.waitForFunction(same=>{
        const p=(window as any).proof
        return p.events.some((e:any)=>e.event==="joining") && (same || !!p.pm.startupCheck?.deferred)
      },scenario==="same")
      const join = await snapshot("joining")
      expect(join.events.filter((e:any)=>e.event==="saveData")).toHaveLength(1)
      expect(join.events.some((e:any)=>e.event==="finish")).toBe(false)
      expect(join.live.review).toBe("Reviews")
      if (scenario!=="same") expect(join.deferred).toBe(true)
      step = "release"
      if (scenario==="reload") {
        await page.reload()
        await waitFinish()
        const next = await snapshot("next")
        expect(next.doc).not.toBe(held.doc)
        expect(next.prior.doc).toBe(held.doc)
        const old = next.prior.events
        const boundary = old.findIndex((e:any)=>e.event==="beforeunload" && e.trusted && e.leaving)
        expect(boundary).toBeGreaterThan(0)
        expect(old.slice(boundary).some((e:any)=>e.event==="saveData" || e.event==="saveSettings")).toBe(false)
        expect(old.some((e:any)=>e.event==="unload" || e.event==="pagehide")).toBe(true)
      } else {
        if (scenario==="resume") await page.evaluate(()=>window.dispatchEvent(new Event("beforeunload")))
        await page.evaluate(()=>(window as any).proof.waiting.save())
        await waitFinish()
        if (scenario==="resume") {
          const leaving = await snapshot("synthetic-exit")
          expect(leaving.leaving).toBe(true)
          expect(leaving.events.filter((e:any)=>e.event==="saveData")).toHaveLength(1)
          await page.evaluate(()=>window.dispatchEvent(new Event("pageshow")))
          await page.waitForFunction(()=>(window as any).proof.events.some((e:any)=>e.event==="done"))
        }
      }
    } else await waitFinish()

    if (scenario==="creation") {
      step = "creation"
      const state = await snapshot("creation")
      expect(state.events.filter((e:any)=>e.event==="Work.injectEACCES")).toHaveLength(1)
      expect(fs.existsSync(file("Work"))).toBe(false)
      expect(fs.existsSync(file("TaskChute/Reviews"))).toBe(true)
    }
    if (scenario==="choice") {
      step = "hold"
      const unresolved = await snapshot("held")
      expect(unresolved.project).toBeNull()
      expect(disk().names?.project).toBeUndefined()
      const prompt = async () => {
        await page.evaluate(()=>{
          const p=(window as any).proof
          p.answer=p.pm.resolveGroupFolderPath("project")
        })
        await expect(page.locator('[data-folder-choice="Project"]')).toBeVisible()
      }
      await prompt()
      await page.locator(".modal-container .taskchute-confirm-modal").screenshot({path:path.join(out,"before.png")})
      await page.locator(".modal-container button.mod-cancel").click()
      expect(await page.evaluate(()=>(window as any).proof.answer)).toBeNull()
      const cancelled = await snapshot("cancel")
      expect(cancelled.project).toBeNull()
      expect(disk().names?.project).toBeUndefined()
      expect(cancelled.events.some((e:any)=>e.event==="saveData")).toBe(false)

      step = "settings-window"
      const popup = page.context().waitForEvent("page",{timeout:4000}).catch(()=>null)
      await page.evaluate(id=>{
        window.app.setting.open()
        window.app.setting.openTabById(id)
      },PLUGIN_ID)
      const preferences = await popup
      if (preferences && preferences !== page) {
        preferences.on("pageerror",()=>popupErrors.push("pageerror"))
        preferences.on("console",m=>{if (m.type()==="error") popupErrors.push("console")})
        await preferences.waitForLoadState()
      }
      await page.waitForFunction(id=>{
        const tab = window.app.setting.activeTab
        return tab?.id===id && tab.containerEl.isConnected && tab.containerEl.querySelectorAll(".setting-item").length>0
      },PLUGIN_ID)
      await page.evaluate(()=>window.app.setting.close())
      if (preferences && preferences !== page) await expect.poll(()=>preferences.isClosed()).toBe(true)
      const returned = await snapshot("returned")
      emit("popup",{distinct:!!preferences && preferences!==page,closed:preferences?.isClosed(),errors:popupErrors.length})
      expect.soft(!!preferences && preferences!==page && preferences.isClosed()).toBe(true)
      expect(returned.doc).toBe(unresolved.doc)
      expect(returned.leaving).toBe(false)
      step = "choose"
      await prompt()
      await page.locator('[data-folder-choice="Project"]').click()
      expect(await page.evaluate(()=>(window as any).proof.answer)).toBe("TaskChute/Project")
      const chosen = await snapshot("chosen")
      expect(chosen.events.filter((e:any)=>e.event==="accepted" && e.name==="Project")).toHaveLength(1)
      for (const event of ["pointerdown","pointerup","click"]) {
        expect(chosen.events.some((e:any)=>e.event===event && e.target==="Project" && e.trusted)).toBe(true)
      }
      expect(disk().names.project).toBe("Project")
      step = "board"
      await page.evaluate(async ()=>{
        const w = window.app.workspace as any
        await w.getLeaf("tab").setViewState({type:"taskchute-project-board",active:true})
      })
      const cards = page.locator(".project-board-card__title")
      await expect(cards).toHaveText(["Course"])
      await page.locator(".project-board-card").first().screenshot({path:path.join(out,"after.png")})
      expect(fs.readFileSync(file("TaskChute/Projects/Other.md"),"utf8")).toBe(note)
    }
    step = "readback"
    const final = await snapshot("final")
    const reread = await page.evaluate(async ()=>{
      const data = await (window as any).proof.plugin.loadData()
      return {names:data.folderNames,minutes:data.defaultReminderMinutes}
    })
    const actual = disk()
    emit("readback",{reread,actual,popupErrors:popupErrors.length})
    const expected = {names:{task:"Tasks",log:"Logs",review:"Reviews",
      ...(scenario==="creation" ? {} : {project:"Project"})},minutes:37}
    expect(actual).toEqual(expected)
    expect(reread).toEqual(actual)
    expect({names:final.live,minutes:final.minutes}).toEqual(actual)
    if (scenario!=="creation") expect(fs.readFileSync(file("TaskChute/Project/Course.md"),"utf8")).toBe(note)
    const events:any[] = final.events
    const only = (event:string)=>events.filter(e=>e.event===event)
    const failed = scenario==="failed" || scenario==="resume"
    const count = failed || scenario==="added" ? 2 : 1
    expect(only("begin")).toHaveLength(1)
    expect(final.waiting).toHaveLength(0)
    if (scenario==="same" || scenario==="added") {
      expect(events.indexOf(only("done")[0])).toBeLessThan(events.indexOf(only("finish")[0]))
    }
    expect(only("finish").map(e=>e.saved)).toEqual([!failed])
    expect(only("saveData")).toHaveLength(count)
    expect(only("saveSettings")).toHaveLength(count)
    expect(only("done")).toHaveLength(count-Number(failed))
    expect(only("injectEIO")).toHaveLength(Number(failed))
    if (count===2) {
      expect(only("saveData")[0].names.review).toBeUndefined()
      expect(only("saveData")[1].names.review).toBe("Reviews")
      expect(events.indexOf(only(failed?"injectEIO":"done")[0])).toBeLessThan(events.indexOf(only("saveData")[1]))
    }
    expect(s.errors.length+popupErrors.length).toBe(0)
    emit("passed",{})
  } catch (error) {
    emit("failed",{at:step,errors:s.errors.length,popupErrors:popupErrors.length})
    await snapshot("diagnostic").catch(()=>{})
    throw error
  } finally {
    await s.close()
  }
})
