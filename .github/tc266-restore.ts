import fs from "node:fs"
import path from "node:path"
import { isDeepStrictEqual as same } from "node:util"
import { test, expect } from "../../fixtures"
import { PLUGIN_ID, openTaskChute } from "../../helpers/aiTask"
import { launchObsidian } from "../../obsidian/tc266-source-launch"

const data = ".obsidian/plugins/" + PLUGIN_ID + "/data.json"
const month = "2025-10"
const date = month+"-01"
const roots = ["TaskChute/Log","TaskChute/Logs"]
const devices = ["sample-a","sample-b"]
const snapshot = month+"-tasks.json"
const record = "records/2025/record-"+date+".md"
const queue = (i:number) => "inbox/"+devices[i]+"/"+month+".jsonl"
const delta = (i:number) => ({
  schemaVersion:1, op:"upsert", entryId:devices[i]+":1", deviceId:devices[i],
  monthKey:month, dateKey:date, recordedAt:date+"T08:00:00.000Z",
  payload:{ instanceId:"instance-"+i, taskId:"tc-task-"+i, taskTitle:"Sample "+i,
    startTime:"08:00", stopTime:"08:30", durationSec:1800+i },
})
const pending = (i:number) => JSON.stringify(delta(i))+"\n"
function emit(stage:string, fields:object) {
  fs.appendFileSync(process.env.TC266_PROOF!,JSON.stringify({stage,...fields})+"\n")
}
function inventory(root:string) {
  return fs.readdirSync(root,{recursive:true,encoding:"utf8"}).sort().map(name=>{
    const file = path.join(root,name)
    const stat = fs.statSync(file,{bigint:true})
    return [name,stat.ino,stat.mtimeNs,stat.ctimeNs,stat.isDirectory() ? null : fs.readFileSync(file)]
  })
}
function correct(value:any) {
  const rows = value.taskExecutions?.[date] ?? []
  return rows.length === 1 && rows[0].entryId === delta(0).entryId &&
    rows[0].instanceId === delta(0).payload.instanceId && rows[0].durationSec === delta(0).payload.durationSec &&
    value.meta?.processedCursor?.[devices[0]] === 1 && !value.meta.processedCursor[devices[1]] &&
    value.meta.revision === 1
}

test("tc266 restore with pending deltas", async ({home}, info) => {
  if (!home || !process.env.TASKCHUTE_E2E_OBSIDIAN) throw Error("isolation required")
  const watches:fs.FSWatcher[] = []
  const events = roots.map(()=>({change:0,rename:0}))
  const original: ReturnType<typeof inventory>[] = []
  let starts = 0
  let chosenBytes = ""
  const options = {
    workDir:info.outputPath("restore"), home, language:"en" as const,
    obsidianExecutable:process.env.TASKCHUTE_E2E_OBSIDIAN,
    ldLibraryPath:process.env.TASKCHUTE_E2E_LD_LIBRARY_PATH ?? "",
    appAsar:process.env.TASKCHUTE_E2E_APP_ASAR ?? "",
    seedVault:{[data]:JSON.stringify({locationMode:"specifiedFolder",specifiedFolder:"Preparation"})},
    beforeRestore(vault:string) {
      const workspace = JSON.parse(fs.readFileSync(path.join(vault,".obsidian/workspace.json"),"utf8"))
      const saved = JSON.stringify(workspace.main).includes('"type":"taskchute-view"')
      emit("before-spawn",{saved,starts:++starts})
      expect(saved).toBe(true)
      if (starts !== 1) return
      const settings = path.join(vault,data)
      const seed = JSON.parse(fs.readFileSync(settings,"utf8"))
      seed.locationMode = "vaultRoot"
      seed.specifiedFolder = ""
      seed.folderNames = {task:"Tasks",project:"Projects",review:"Reviews",goal:"Goals"}
      fs.writeFileSync(settings,JSON.stringify(seed))
      for (const [i,dir] of roots.entries()) {
        const root = path.join(vault,dir)
        fs.mkdirSync(path.join(root,"inbox",devices[i]),{recursive:true})
        fs.writeFileSync(path.join(root,queue(i)),pending(i))
        fs.writeFileSync(path.join(root,snapshot),JSON.stringify({
          taskExecutions:{},dailySummary:{},meta:{revision:0,processedCursor:{}},
        }))
        for (const name of ["",...fs.readdirSync(root,{recursive:true,encoding:"utf8"})]) {
          const file = path.join(root,name)
          if (fs.statSync(file).isDirectory()) watches.push(fs.watch(file,event=>events[i][event]++))
        }
        original.push(inventory(root))
      }
      const bothPending = roots.every((dir,i) => fs.readFileSync(path.join(vault,dir,queue(i)),"utf8") === pending(i))
      emit("armed",{directories:watches.length,bothPending})
      expect(bothPending && watches.length >= 6).toBe(true)
    }
  }
  const s = await launchObsidian(options)
  const read = (name:string)=>fs.readFileSync(path.join(s.vaultDir,name),"utf8")
  const settle = async () => {
    await expect(s.page.locator(".taskchute-view-root")).toBeVisible()
    await s.page.evaluate(async ()=>{
      const view = window.app.workspace.getLeavesOfType("taskchute-view")[0].view as any
      await view.taskReloadCoordinator.settled()
    })
  }
  const check = async (stage:string, chosen=false) => {
    const stats = await s.page.evaluate(id=>{
      const plugin = window.app.plugins.plugins[id] as any
      return {...(window as any).tc266.stats,held:plugin.pathManager.peekGroupFolderPath("log") === null}
    },PLUGIN_ID)
    const unchanged = roots.map((name,i)=>same(inventory(path.join(s.vaultDir,name)),original[i]))
    const configured = JSON.parse(read(data)).folderNames?.log === (chosen ? "Log" : undefined)
    const selected = read(roots[0]+"/"+snapshot)
    const integrated = correct(JSON.parse(selected))
    const inputs = roots.every((root,i)=>read(root+"/"+queue(i)) === pending(i))
    const note = path.join(s.vaultDir,roots[0],record)
    const singleRecord = fs.existsSync(note) && (fs.readFileSync(note,"utf8").match(/entryId:/g) ?? []).length === 1
    const sameOnReload = !chosenBytes || chosenBytes === selected
    const ambiguous = s.consoleLines.filter(l=>l.includes("AmbiguousFolderError")).length
    emit(stage,{stats,events,unchanged,configured,integrated,inputs,singleRecord,sameOnReload,ambiguous,exceptions:s.errors.length})
    expect([configured,inputs,unchanged[1],sameOnReload]).toEqual([true,true,true,true])
    expect([events[1].change,events[1].rename,ambiguous,s.errors.length,stats.warnings,stats.errors,stats.otherApplied]).toEqual([0,0,0,0,0,0,0])
    expect(stats.requests).toBeGreaterThan(0)
    expect(stats.held).toBe(!chosen)
    if (!chosen) {
      expect([stats.firstBoth,stats.firstUnset,stats.firstHeld,unchanged[0]]).toEqual([true,true,true,true])
      expect([events[0].change,events[0].rename,stats.reconciles,stats.prunes,stats.inboxes,stats.applied,stats.commits]).toEqual([0,0,0,0,0,0,0])
    } else {
      expect([integrated,singleRecord]).toEqual([true,true])
      expect(stats.reconciles).toBeGreaterThan(0)
      expect(stats.inboxes).toBeGreaterThan(0)
      expect(stats.roots).toBeGreaterThan(0)
      expect([stats.applied,stats.commits]).toEqual(chosenBytes ? [0,0] : [1,1])
      chosenBytes = selected
    }
  }
  const prompt = async () => {
    await s.page.evaluate(id=>{
      const p = window.app.plugins.plugins[id] as any
      ;(window as any).pendingLog = p.pathManager.resolveGroupFolderPath("log")
    },PLUGIN_ID)
    await expect(s.page.locator('button[data-folder-choice="Log"]')).toBeVisible()
  }
  try {
    await openTaskChute(s.page)
    await settle()
    await s.page.evaluate(()=>{ window.app.workspace.requestSaveLayout() })
    await expect.poll(()=> {
      try {return JSON.stringify(JSON.parse(read(".obsidian/workspace.json")).main).includes('"type":"taskchute-view"')}
      catch {return false}
    },{timeout:15000}).toBe(true)
    await s.reopen()
    emit("started",{events,stats:await s.page.evaluate(()=>(window as any).tc266?.stats)})
    await settle()
    await check("restored")
    await prompt()
    await s.page.locator(".modal-container button.mod-cancel").click()
    expect(await s.page.evaluate(async ()=>(await (window as any).pendingLog) === null)).toBe(true)
    await settle()
    await check("cancelled")
    await prompt()
    await check("before-choice")
    await s.page.locator('button[data-folder-choice="Log"]').click()
    expect(await s.page.evaluate(async ()=>(await (window as any).pendingLog) === "TaskChute/Log")).toBe(true)
    await settle()
    await check("chosen",true)
    await s.reopen()
    await settle()
    await check("reopened",true)
  } finally {
    await s.close()
    for (const watch of watches) watch.close()
    emit("end",{starts,events,exceptions:s.errors.length})
    expect([events[1].change,events[1].rename,s.errors.length]).toEqual([0,0,0])
  }
})
