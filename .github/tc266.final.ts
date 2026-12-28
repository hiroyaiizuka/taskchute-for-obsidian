import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { test, expect } from "../../fixtures"
import { enableAiTasks, openTaskChute, PLUGIN_ID, showBoard, taskRow, todayKey } from "../../helpers/aiTask"
import { writeFakeAgent } from "../../helpers/fakeAgent"
import { launchObsidian, type ObsidianSession } from "../../obsidian/tc266-launch"

const data = ".obsidian/plugins/" + PLUGIN_ID + "/data.json"
const root = "TaskChute/"
const date = new Date()
const day = [date.getFullYear(), date.getMonth()+1, date.getDate()].map(n => String(n).padStart(2,"0")).join("-")
const note = (id:string, time:string, extra="") =>
  '---\ntags: [task]\ntaskId: ' + id + '\nscheduled_time: "' + time + '"\ntarget_date: "' + day + '"\n' + extra + '---\n'
const proof = (stage:string, result:unknown) => {
  const line = JSON.stringify({stage, result})
  fs.appendFileSync("evidence/observations.jsonl", line + "\n")
  console.log("TC266", line)
}
const read = (s:ObsidianSession, file:string) => fs.readFileSync(path.join(s.vaultDir,file),"utf8")
const choice = (s:ObsidianSession, kind:string) => JSON.parse(read(s,data)).folderNames?.[kind] ?? null
async function lookup(page:Page, kind:string) {
  return page.evaluate(([id,key]) => {
    const p = window.app.plugins.plugins[id] as any
    return [p.pathManager.peekGroupFolderPath(key), p.settings.folderNames?.[key] ?? null]
  }, [PLUGIN_ID,kind])
}

async function sample(home:string, workDir:string, kind:"Task"|"Log", seedVault:Record<string,string>,
    exercise:(s:ObsidianSession, verify:(stage:string, selected:boolean)=>Promise<void>)=>Promise<void>) {
  const events:string[] = []
  const watchers:fs.FSWatcher[] = []
  const dirs = [root+kind, root+kind+"s"]
  const options = {
    workDir, home, language:"en" as const, seedVault,
    obsidianExecutable:process.env.TASKCHUTE_E2E_OBSIDIAN!,
    ldLibraryPath:process.env.TASKCHUTE_E2E_LD_LIBRARY_PATH ?? "",
    appAsar:process.env.TASKCHUTE_E2E_APP_ASAR ?? "",
    observe(vault:string) {
      for (const dir of dirs) watchers.push(fs.watch(path.join(vault,dir), (type,file) => events.push(dir+"/"+file+":"+type)))
    },
  }
  let s:ObsidianSession|undefined
  try {
    s = await launchObsidian(options)
    const session = s
    const verify = async (stage:string, selected:boolean) => {
      const key = kind.toLowerCase()
      const memory = await lookup(session.page,key)
      const disk = choice(session,key)
      const contents = dirs.map(dir=>fs.readdirSync(path.join(session.vaultDir,dir)).sort())
      proof(kind+" "+stage,{memory,disk,contents,events:[...new Set(events)], errors:session.errors})
      expect(memory).toEqual(selected ? [root+kind,kind] : [null,null])
      expect(disk).toBe(selected ? kind : null)
      for (const [index,dir] of dirs.entries()) {
        if (selected && kind==="Log" && index===0) continue
        const paths = Object.keys(seedVault).filter(p=>p.startsWith(dir+"/"))
        expect(contents[index]).toEqual(paths.map(p=>path.basename(p)).sort())
        for (const file of paths) expect(read(session,file)).toBe(seedVault[file])
        expect(events.filter(e=>e.startsWith(dir+"/"))).toEqual([])
      }
      expect(session.errors).toEqual([])
    }
    expect(watchers).toHaveLength(2)
    await s.page.waitForFunction(id=>window.app.workspace.layoutReady && !!(window.app.plugins.plugins[id] as any)?.pathManager, PLUGIN_ID)
    expect(await todayKey(s.page)).toBe(day)
    await verify("loaded",false)
    await exercise(s,verify)
  } finally {
    if (s) {
      proof(kind+" end",{errors:s.errors,events:[...new Set(events)], state:await s.page.evaluate(() => ({
        choices:Array.from(document.querySelectorAll("[data-folder-choice]"),e=>e.textContent),
        rows:Array.from(document.querySelectorAll(".task-item"),e=>[e.getAttribute("data-task-path"),e.getAttribute("data-slot")]),
        cards:Array.from(document.querySelectorAll(".bot-card__title"),e=>e.textContent),
      })).catch(()=>null)})
      await s.close()
    }
    for (const watcher of watchers) watcher.close()
  }
}

const project = "Projects/Course site.md"
const wanted = root+"Task/Publish.md", other = root+"Tasks/Other.md"
const goal = "Publish the course"
const question = ["Project check","Publish check","Other check"]
const taskSeed = {
  [data]:JSON.stringify({projectsFolder:"Projects",goalFeatureEnabled:true,goalsFolder:"Goals",
    folderNames:{log:"Logs",review:"Reviews",project:"Projects",goal:"Goals"}}),
  ["Goals/"+goal+".md"]:"---\nstatus: in-progress\n---\n",
  [project]:'---\nstatus: todo\ngoal: "[[Publish the course]]"\n---\n',
  [wanted]:note("tc-task-publish","16:30","project_path: "+project+"\n"),
  [other]:note("tc-task-other","17:30","project_path: "+project+"\n")
}

async function indexed(page:Page, files:string[]) {
  await page.waitForFunction(paths=>paths.every(f=>!!(window.app as any).metadataCache.getCache(f)?.frontmatter),files)
}

async function showHome(page:Page, after:boolean) {
  await page.setViewportSize({width:1500,height:900})
  await openTaskChute(page)
  if (after) {
    await expect(taskRow(page,wanted)).toBeVisible()
    await expect(taskRow(page,other)).toHaveCount(0)
    proof("reloaded task list",await page.locator(".taskchute-view-root .task-item").evaluateAll(rows=>rows.map(el=>el.getAttribute("data-task-path"))))
  }
  await page.locator('.taskchute-view-root [data-screen="bots"]').click()
  const home = page.locator(".bot-view:visible")
  const cards = home.locator(".bot-card .bot-card__title")
  await expect(home.locator(".bot-section")).toHaveCount(4)
  await expect(home.locator('[data-job="patrol"]')).toBeVisible()
  await expect(home.locator(".bot-suggestion")).toContainText("Plan next lesson")
  await expect(cards).toHaveCount(3)
  const all = (await cards.allTextContents()).sort()
  expect(all).toEqual([...question].sort())
  await home.locator(".bot-goal").click()
  await page.locator(".menu-item",{hasText:goal}).click()
  await expect(home.locator(".bot-goal__name")).toHaveText("🎯 "+goal)
  const filtered = (await cards.allTextContents()).sort()
  proof(after?"bot reloaded":"bot held",{all,filtered,goal:await home.locator(".bot-goal__name").innerText(),
    sections:await home.locator(".bot-section__title").allTextContents()})
  expect(filtered).toEqual(question.slice(0,after?2:1).sort())
  await expect(cards.first()).toBeVisible()
}

test("tc266 bot goals and task lookup", async ({home},info)=>{
  await sample(home!,info.outputPath("sample"),"Task",taskSeed,async(s,verify)=>{
    const cli = writeFakeAgent(home!).cli
    const page = s.page
    const files = Object.keys(taskSeed).filter(f=>f.endsWith(".md"))
    await indexed(page,files)
    await enableAiTasks(page,cli)
    await showBoard(page,"human")
    await page.waitForFunction(id=>(window.app.plugins.plugins[id] as any).bots?.store.loaded,PLUGIN_ID)
    await page.evaluate(async ({id,project,question})=>{
      const store = (window.app.plugins.plugins[id] as any).bots.store
      const bot = await store.create("Course site",[project])
      for(const [i,target] of [project,"tc-task-publish","tc-task-other"].entries()) {
        await store.addItem({bot:bot.id,dedupeKey:"stalled:"+target,question:question[i],options:["Yes","No"],reason:"Check"})
      }
      await store.addSuggestion(bot,{title:"Plan next lesson",project,reason:"Sample"})
      await store.reload()
    },{id:PLUGIN_ID,project,question})
    await showHome(page,false)
    await verify("filtered",false)
    await page.evaluate(id=>{
      ;(window as any).tc266Choice=(window.app.plugins.plugins[id] as any).pathManager.resolveGroupFolderPath("task")
    },PLUGIN_ID)
    const button=page.locator('button[data-folder-choice="Task"]')
    await expect(button).toHaveText(root+"Task")
    await verify("prompt",false)
    await button.click()
    expect(await page.evaluate(()=>(window as any).tc266Choice)).toBe(root+"Task")
    await page.evaluate(()=>Promise.all(window.app.workspace.getLeavesOfType("taskchute-view")
      .map(leaf=>(leaf.view as any).taskReloadCoordinator.settled())))
    await verify("chosen",true)
    await page.evaluate(async ()=>{
      await window.app.workspace.detachLeavesOfType("taskchute-bot")
      await window.app.workspace.detachLeavesOfType("taskchute-view")
    })
    await s.reopen()
    await indexed(s.page,files)
    await enableAiTasks(s.page,cli)
    await showBoard(s.page,"human")
    await s.page.waitForFunction(id=>(window.app.plugins.plugins[id] as any).bots?.store.loaded,PLUGIN_ID)
    await showHome(s.page,true)
    await verify("reopened",true)
  })
})

const morning="8:00-12:00", noon="12:00-16:00", evening="16:00-0:00"
const routine=root+"Tasks/Routine.md", peer=root+"Tasks/Peer.md"
const fileName=day.slice(0,7)+"-state.json"
const statePath=root+"Log/"+fileName, otherPath=root+"Logs/"+fileName
const planned={slotOverrides:{"tc-task-a":evening},orders:{["tc-task-a::"+evening]:700,["tc-task-b::"+noon]:900}}
const month=(plan:object) => JSON.stringify({
  days:{[day]:{hiddenRoutines:[],deletedInstances:[],duplicatedInstances:[],...plan}},
  metadata:{version:"1.0",lastUpdated:new Date().toISOString()}
})
const logSeed={
  [data]:JSON.stringify({dayCommentsEnabled:true,useOrderBasedSort:true,folderNames:{task:"Tasks",review:"Reviews",project:"Projects",goal:"Goals"}}),
  [routine]:note("tc-task-a","08:30",'isRoutine: true\nroutine_type: daily\nroutine_interval: 1\nroutine_enabled: true\nroutine_start: "'+day+'"\n'),
  [peer]:note("tc-task-b","12:30"),
  [statePath]:month(planned),
  [otherPath]:month({slotOverrides:{"tc-task-a":noon},orders:{["tc-task-a::"+noon]:20,["tc-task-b::"+noon]:50}})
}

async function placement(s:ObsidianSession, stage:string, chosen:boolean, saved=false) {
  const page=s.page
  await page.evaluate(async ()=>{
    const view = (window.app.workspace.getLeavesOfType("taskchute-view")[0].view as any)
    await view.taskReloadCoordinator.settled()
  })
  const rendered=await page.locator(".taskchute-view-root .task-item[data-task-path]").evaluateAll(rows=>
    rows.map(row=>[row.getAttribute("data-task-path"),row.getAttribute("data-slot")]))
  const model=await page.evaluate(()=>{
    const view = window.app.workspace.getLeavesOfType("taskchute-view")[0].view as any
    return { current:view.getSectionConfig().getCurrentTimeSlot(new Date()),
      rows:view.taskInstances.map((i:any)=>[i.task.taskId,i.slotKey,i.order]).sort(),
      comments:view.dayStateManager.getComments().map((c:any)=>c.text) }
  })
  const onDisk = JSON.parse(read(s,statePath)).days[day]
  proof("log "+stage,{day,rendered,model,onDisk,other:JSON.parse(read(s,otherPath)).days[day]})
  expect(model.current).toBe(noon)
  expect(rendered).toEqual(expect.arrayContaining([[routine,chosen?evening:morning],[peer,noon]]))
  expect(onDisk.slotOverrides).toEqual(planned.slotOverrides)
  expect(onDisk.orders).toEqual(planned.orders)
  expect(read(s,otherPath)).toBe(logSeed[otherPath])
  if (chosen) expect(model.rows).toEqual([["tc-task-a",evening,700],["tc-task-b",noon,900]])
  else {
    expect(model.rows.map(([id,slot])=>[id,slot])).toEqual([["tc-task-a",morning],["tc-task-b",noon]])
    expect(model.rows[1][2]).not.toBe(900)
  }
  if (saved) {
    expect(model.comments).toEqual(["proof of persistence"])
    expect(onDisk.comments.map((c:any)=>c.text)).toEqual(model.comments)
  }
}

test("tc266 log hold cancel choose and persist",async ({home},info)=>{
  await sample(home!,info.outputPath("sample"),"Log",logSeed,async(s,verify)=>{
    const page=s.page
    await indexed(page,[routine,peer])
    await openTaskChute(page)
    await expect(taskRow(page,routine)).toBeVisible()
    await expect(taskRow(page,peer)).toBeVisible()
    await placement(s,"initial boundary",false)
    await verify("held",false)
    const choose=page.locator('button[data-folder-choice="Log"]')
    const move=async()=>{
      await expect(choose).toHaveCount(0)
      await page.evaluate(({routine,noon})=>{
        const view=window.app.workspace.getLeavesOfType("taskchute-view")[0].view as any
        const item=view.taskInstances.find((i:any)=>i.task.path===routine)
        ;(window as any).tc266Move=view.taskMutationService.moveInstanceToSlot(item,noon,0)
      },{routine,noon})
      await expect(choose).toHaveText(root+"Log")
      await expect(page.locator('button[data-folder-choice="Logs"]')).toHaveText(root+"Logs")
    }
    await move()
    await verify("prompt",false)
    await page.locator(".modal-container button.mod-cancel").click()
    await page.evaluate(()=>(window as any).tc266Move)
    await placement(s,"cancelled",false)
    await verify("cancelled",false)
    await move()
    await verify("before choice",false)
    await choose.click()
    await page.evaluate(()=>(window as any).tc266Move)
    await placement(s,"chosen",true)
    await verify("chosen",true)
    await page.evaluate(async key=>{
      const view=window.app.workspace.getLeavesOfType("taskchute-view")[0].view as any
      await view.dayStateManager.addCommentTo(key,{text:"proof of persistence"})
    },day)
    await expect.poll(()=>{
      try {return JSON.parse(read(s,statePath)).days[day].comments?.[0]?.text} catch {return null}
    }).toBe("proof of persistence")
    await placement(s,"persisted",true,true)
    await verify("persisted",true)
    await page.evaluate(()=>window.app.workspace.detachLeavesOfType("taskchute-view"))
    await s.reopen()
    await indexed(s.page,[routine,peer])
    await openTaskChute(s.page)
    await expect(taskRow(s.page,routine)).toBeVisible()
    await placement(s,"reopened",true,true)
    await verify("reopened",true)
  })
})
