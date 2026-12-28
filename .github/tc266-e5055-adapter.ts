import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { todayKey, openTaskChute, taskRow } from "../../helpers/aiTask"
import { test, expect } from "../../fixtures"
import { PLUGIN_ID } from "../../obsidian/paths"
import { launchObsidian } from "../../obsidian/tc266-e5055-launch"

const DATA_REL = `.obsidian/plugins/${PLUGIN_ID}/data.json`
const LOG_REL = "TaskChute/Log"
const LOGS_REL = "TaskChute/Logs"
const MONTH = "2025-10"
const DATE = `${MONTH}-01`
const SNAPSHOT_NAME = `${MONTH}-tasks.json`

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

function sampleSnapshotJson(): string {
  return JSON.stringify({
    taskExecutions: {},
    dailySummary: {},
    meta: { revision: 0, processedCursor: {} },
  })
}

function sampleDeltaJsonl(device: string, index: number): string {
  return (
    JSON.stringify({
      schemaVersion: 1,
      op: "upsert",
      entryId: `${device}:1`,
      deviceId: device,
      monthKey: MONTH,
      dateKey: DATE,
      recordedAt: `${DATE}T08:00:00.000Z`,
      payload: {
        instanceId: `instance-${index}`,
        taskId: `tc-task-${index}`,
        taskTitle: `Sample ${index}`,
        startTime: "08:00",
        stopTime: "08:30",
        durationSec: 1800 + index,
      },
    }) + "\n"
  )
}

function writeFilledLogDir(vaultDir: string, relDir: string, device: string, index: number): void {
  const targetDir = path.join(vaultDir, relDir)
  const inboxDir = path.join(targetDir, "inbox", device)
  fs.mkdirSync(inboxDir, { recursive: true })
  fs.writeFileSync(path.join(targetDir, SNAPSHOT_NAME), sampleSnapshotJson())
  fs.writeFileSync(path.join(inboxDir, `${MONTH}.jsonl`), sampleDeltaJsonl(device, index))
}

function emitObservation(entry: Record<string, unknown>): void {
  const out = process.env.TC266_OBSERVATIONS
  if (!out) throw new Error("TC266_OBSERVATIONS is required")
  fs.appendFileSync(out, JSON.stringify(entry) + "\n")
}

const today = "taskchute-view"
const board = "taskchute-project-board"
const task = "TaskChute/Task"
const project = "TaskChute/Project"
const notes = ["Sample.md", "Other.md"]
const card = "---\nstatus: todo\n---\n"
const mac = ["empty", "DS_Store", "ordinary"]
const linux = ["remember", "unset", "rename", "retry", "arrival", "late", "close", "synthetic", "control", "fresh", "board", "settled", "closed-load", "dispose"]

// A second plugin in the disposable vault observes the registered factories.
// Attach counters before onOpen. Leave the TaskChute bundle byte-for-byte intact.
const observer = String.raw`
const {Plugin} = require("obsidian")
module.exports = class extends Plugin {
  onload() {
    const {workspace:w,vault:v} = this.app
    const stats = {order:[],lists:[],saves:[],applied:[],writes:0,checks:[],reconciles:0,renameRegistrations:0,renames:[]}
    const p = window.proof = {stats, fault:[], delay:[], hidden:[], release:[],views:{}}
    const mark = name => stats.order.push([name,w.layoutReady === true])
    mark("observer")
    w.onLayoutReady(()=>mark("ready"))
    const originalList = v.adapter.list.bind(v.adapter)
    v.adapter.list = async (file,...args) => {
      if (!/^TaskChute\/(Task|Log|Project)s?$/.test(file)) return originalList(file,...args)
      const item = {file, ready:w.layoutReady}
      stats.lists.push(item)
      if (p.delay.includes(file)) await new Promise(resolve=>p.release.push(resolve))
      if (p.fault.includes(file)) {
        item.injected = "EIO"
        throw Object.assign(new Error("test EIO"),{code:"EIO"})
      }
      try {
        const result = await originalList(file,...args)
        item.native = result
        return result
      } catch (error) {
        item.nativeError = error.code || error.name
        throw error
      }
    }
    function count(obj,key,label=key) {
      const fn = obj[key]
      if (typeof fn !== "function") throw Error("Missing "+key)
      obj[key] = function(...args) {
        stats[label] = (stats[label] || 0)+1
        mark(label)
        return fn.apply(this,args)
      }
    }
    const register = Plugin.prototype.registerView
    Plugin.prototype.registerView = function(type,create) {
      if (!["taskchute-view","taskchute-project-board"].includes(type)) return register.call(this,type,create)
      if (!p.plugin) {
        p.plugin = this
        const paths = this.pathManager
        mark("registered")
        const state = paths.folderState.bind(paths)
        paths.folderState = file => p.hidden.includes(file) ? {exists:false,filled:false} : state(file)
        const check = paths.checkFolderContents.bind(paths)
        paths.checkFolderContents = async (kind,...args) => {
          const item = {kind,ready:w.layoutReady}
          stats.checks.push(item)
          mark("check:"+kind)
          item.result = await check(kind,...args)
          return item.result
        }
        const save = this.saveData.bind(this)
        this.saveData = async data => {
          const item = {names:{...data.folderNames},ready:w.layoutReady}
          stats.saves.push(item)
          await save(data)
          item.done = true
        }
      }
      return register.call(this,type,leaf=>{
        mark("construct:"+type)
        const view = p.views[type] = create(leaf)
        count(view,"onOpen","open:"+type)
        count(view,"onClose","close:"+type)
        if (type === "taskchute-project-board") {
          count(view,"loadData","boardReads")
          count(view,"render","boardDraws")
          return view
        }
        for (const method of ["loadInitialTasks","reloadTasksAndRestore","loadTasks","renderTaskList","setupEventListeners","handleFileRename"]) count(view,method)
        count(view.taskListRenderer,"render","todayDraws")
        const setup = view.setupEventListeners.bind(view)
        view.setupEventListeners = () => {
          const on = v.on
          v.on = function(name,...args) {
            if (name === "rename") stats.renameRegistrations++
            return on.call(this,name,...args)
          }
          try { return setup() } finally { v.on = on }
        }
        const rename = view.handleFileRename.bind(view)
        view.handleFileRename = (file,oldPath) => {
          stats.renames.push([oldPath,file.path])
          return rename(file,oldPath)
        }
        count(view,"duplicateSelectedTask","keyboardCommand")
        count(view.taskKeyboardController,"initialize","keyboardInit")
        count(view.taskSelectionController,"handleContainerClick","selectionClick")
        const load = view.loadTasks.bind(view)
        view.loadTasks = async (...args)=>{
          if (p.pauseLoad) await new Promise(resolve=>p.release.push(resolve))
          return load(...args)
        }
        const r = view.executionLogService.logReconciler
        count(r,"reconcilePendingDeltas","reconciles")
        const apply = r.applyRecordsToSnapshot.bind(r)
        r.applyRecordsToSnapshot = (rows,...args)=>{
          const n = apply(rows,...args)
          if (n) stats.applied.push({records:rows.map(row=>[row.dateKey.slice(0,7),row.op,row.deviceId]),n})
          return n
        }
        const writer = r.snapshotWriter
        const write = writer.writeWithConflictDetection.bind(writer)
        writer.writeWithConflictDetection = async (month,...args)=>{
          const result = await write(month,...args)
          if (month === "2025-10") stats.writes++
          return result
        }
        return view
      })
    }
  }
}
`

async function change(page: Page, params: Record<string, unknown>) {
  await page.evaluate(values => Object.assign((window as any).proof, values) && true, params)
}

async function display(page: Page, type: string, wait = true) {
  await page.evaluate(async ({ type, wait }) => {
    const w = window.app.workspace as any
    const existing = w.getLeavesOfType(type)[0]
    if (existing) {
      await w.revealLeaf(existing)
      return
    }
    const leaf = w.getLeaf("tab")
    const opened = leaf.setViewState({ type, active: true })
    if (wait) await opened
  }, { type, wait })
}
async function detach(page: Page, type: string) {
  await page.evaluate(t => window.app.workspace.detachLeavesOfType(t), type)
}
async function resume(page: Page) {
  await page.evaluate(() => {
    const p = (window as any).proof
    p.delay = []
    p.pauseLoad = false
    for (const done of p.release.splice(0)) done()
  })
}
async function reload(page: Page) {
  await page.evaluate(async t => {
    await (window as any).proof.views[t].reloadTasksAndRestore({runBoundaryCheck:true})
  }, today)
}

for (const scenario of process.platform === "darwin" ? mac : linux) {
  test("tc266 " + scenario, async ({home}, info) => {
    const obsidianExecutable = process.env.TASKCHUTE_E2E_OBSIDIAN
    if (!home || !obsidianExecutable) throw Error("Missing isolated launch")
    const isMac = mac.includes(scenario)
    const logs = ["remember","unset"].includes(scenario)
    const restoring = ["retry","board"].includes(scenario) ? board : today
    let restores = 0
    let day = ""
    const emit = (stage:string, values:object) => emitObservation({scenario,stage,...values})
    const names:Record<string,string> = {task:"Task",project:"Project",log:"Logs",review:"Reviews",goal:"Goals"}
    if (scenario === "unset") delete names.log
    if (scenario === "fresh") {
      delete names.task
      delete names.log
    }
    if (scenario === "board") delete names.project
    const options = {
      workDir:info.outputPath("proof"), home, language:"en" as const, obsidianExecutable,
      ldLibraryPath:process.env.TASKCHUTE_E2E_LD_LIBRARY_PATH ?? "",
      appAsar:process.env.TASKCHUTE_E2E_APP_ASAR ?? "",
      seedVault:{[DATA_REL]:JSON.stringify({locationMode:"specifiedFolder",specifiedFolder:"Preparation"})},
      beforeRestore(vault:string) {
        const layout = JSON.stringify(JSON.parse(fs.readFileSync(path.join(vault,".obsidian/workspace.json"),"utf8")).main)
        emit("before-spawn",{restores:++restores,saved:layout.includes(restoring)})
        expect(layout).toContain(restoring)
        if (restores > 1) return
        const write = (file:string,value:string) => {
          const dest = path.join(vault,file)
          fs.mkdirSync(path.dirname(dest),{recursive:true})
          fs.writeFileSync(dest,value)
        }
        const seed = JSON.parse(fs.readFileSync(path.join(vault,DATA_REL),"utf8"))
        write(DATA_REL,JSON.stringify({...seed,folderNames:names,locationMode:"vaultRoot",specifiedFolder:"",
          projectsFolder:"",projectTitlePrefix:"",projectBoardView:"board"}))
        for (const name of notes) write(task+"/"+name,'---\ntags: [task]\ntarget_date: "'+day+'"\n---\n')
        write(project+"/Course.md",card)
        if (logs) {
          for (const [i,root] of [LOG_REL,LOGS_REL].entries()) writeFilledLogDir(vault,root,"sample-"+i,i)
        }
        if (scenario==="fresh") writeFilledLogDir(vault,LOG_REL,"sample-0",0)
        write(".obsidian/hotkeys.json",JSON.stringify({"taskchute-plus:duplicate-selected-task":[{modifiers:["Mod","Shift"],key:"Y"}]}))
        const config = logs ? {hidden:[scenario==="remember"?LOGS_REL:LOG_REL],fault:[scenario==="remember"?LOGS_REL:LOG_REL]}
          : scenario==="retry" ? {fault:[project]} : {}
        if (scenario==="retry") fs.renameSync(path.join(vault,project),path.join(vault,project+"s"))
        write(".obsidian/plugins/tc-observer/manifest.json",JSON.stringify({
          id:"tc-observer",name:"TC Observer",author:"Test",description:"Disposable",minAppVersion:"1.0.0",version:"1.0.0"}))
        write(".obsidian/plugins/tc-observer/main.js",observer.replace("mark(\"observer\")",
          "Object.assign(p,"+JSON.stringify(config)+"); mark(\"observer\")"))
        write(".obsidian/community-plugins.json",JSON.stringify(["tc-observer",PLUGIN_ID]))
      }
    }
    const s = await launchObsidian(options)
    const file = (name:string) => path.join(s.vaultDir,name)
    const read = (name:string) => fs.readFileSync(file(name),"utf8")
    const settings = () => JSON.parse(read(DATA_REL)).folderNames
    async function snapshot(stage:string) {
      const data = await s.page.evaluate(() => {
        const p = (window as any).proof
        const pm = p?.plugin?.pathManager
        const visible = (selector:string) => Array.from(document.querySelectorAll<HTMLElement>(selector))
          .filter(el=>el.getClientRects().length).map(el=>el.dataset.taskPath || el.innerText)
        return {ready:window.app.workspace.layoutReady,stats:p?.stats,waiting:p?.release.length,
          memory:p?.plugin?.settings.folderNames,canVerify:pm?.canVerify(),
          paths:["task","project","log"].map(k=>pm?.peekGroupFolderPath(k)),
          rows:visible(".task-item[data-task-path]"),cards:visible(".project-board-card__title")}
      })
      const value = {...data,disk:settings(),errors:s.errors.length}
      emit(stage,value)
      return value
    }
    async function persist() {
      await s.page.evaluate(()=> (window.app.workspace as any).requestSaveLayout())
      await expect.poll(()=>{
        try {return JSON.stringify(JSON.parse(read(".obsidian/workspace.json")).main).includes(restoring)}
        catch {return false}
      },{timeout:15000}).toBe(true)
    }
    try {
      day = await todayKey(s.page)
      if (restoring === board) await display(s.page,board)
      else await openTaskChute(s.page)
      await persist()
      await s.reopen()
      await sleep(1600)
      const version = await s.page.evaluate(()=>(window as any).require("electron").ipcRenderer.sendSync("version"))
      emit("runtime",{version})
      expect(version).toBe("1.13.7")
      const first = await snapshot("restored")
      expect(first.stats?.order.some(([key]:string[])=>key==="open:"+restoring)).toBe(true)
      expect(fs.readFileSync(file(".obsidian/plugins/"+PLUGIN_ID+"/main.js")).equals(fs.readFileSync("main.js"))).toBe(true)
      const page = s.page
      if (isMac) {
        await expect(taskRow(page,task+"/Sample.md")).toBeVisible()
        expect(first.disk.task).toBe("Task")
        await page.evaluate(async ({task,notes,scenario})=>{
          const v = window.app.vault as any
          await v.createFolder(task+"s")
          for (const name of notes) await v.rename(v.getAbstractFileByPath(task+"/"+name),task+"s/"+name)
          if (scenario==="ordinary") await v.create(task+"/readme.md","# retained")
          if (scenario==="DS_Store") await v.adapter.write(task+"/.DS_Store","metadata")
        },{task,notes,scenario})
        await sleep(2100)
        const list = async () => s.page.evaluate(async root => {
          const v = window.app.vault as any
          return {native:await v.adapter.list(root),indexed:v.getAbstractFileByPath(root)?.children.map((f:any)=>f.name)}
        },task)
        emit("moved",{old:fs.readdirSync(file(task)),current:fs.readdirSync(file(task+"s")),listing:await list()})
        const moved = await snapshot("after-move")
        await s.reopen()
        await sleep(1800)
        emit("restart-list",{listing:await list()})
        const again = await snapshot("restart")
        const expected = scenario==="ordinary"?"Task":"Tasks"
        expect.soft(moved.stats.saves.length-first.stats.saves.length).toBe(expected==="Tasks"?1:0)
        expect.soft(again.stats.saves).toHaveLength(0)
        for (const value of [moved,again]) {
          expect.soft(value.disk.task).toBe(expected)
          expect.soft(value.paths[0]).toBe("TaskChute/"+expected)
          expect.soft(value.rows.sort()).toEqual(expected==="Tasks"?notes.map(n=>task+"s/"+n).sort():[])
        }
        return
      }
      if (logs) {
        const chosen = scenario==="remember"?1:0
        const both = [LOG_REL,LOGS_REL]
        const inspect = async (stage:string, applied:boolean) => {
          await sleep(1400)
          const value = await snapshot(stage)
          const records = both.map((root,i)=>{
            const bytes = read(root+"/"+SNAPSHOT_NAME)
            const json = JSON.parse(bytes)
            const entries = json.taskExecutions?.[DATE] ?? []
            return {unchanged:bytes===sampleSnapshotJson(),pending:read(root+"/inbox/sample-"+i+"/"+MONTH+".jsonl")===sampleDeltaJsonl("sample-"+i,i),
              revision:json.meta.revision,cursor:json.meta.processedCursor,ids:entries.map((r:any)=>r.entryId)}
          })
          emit(stage+"-files",{records})
          expect(records.every(r=>r.pending)).toBe(true)
          expect(records[1-chosen].unchanged).toBe(true)
          if (!applied) {
            expect(records[chosen].unchanged).toBe(true)
            expect(value.stats.reconciles).toBe(0)
            expect(value.stats.writes).toBe(0)
            expect(value.disk.log).toBe(names.log)
          } else {
            expect(value.disk.log).toBe(chosen?"Logs":"Log")
            expect(records[chosen].ids).toEqual(["sample-"+chosen+":1"])
            expect(records[chosen].revision).toBe(1)
            expect(records[chosen].cursor["sample-"+chosen]).toBe(1)
            expect(value.stats.writes).toBe(1)
            const sample = value.stats.applied.filter((group:any)=>group.records.some(([month]:string[])=>month===MONTH))
            expect(sample).toEqual([{records:[[MONTH,"upsert","sample-"+chosen]],n:1}])
            await expect(taskRow(page,task+"/Sample.md")).toBeVisible()
          }
        }
        expect(first.stats.lists.some((x:any)=>x.injected==="EIO")).toBe(true)
        await inspect("failed",false)
        await reload(page)
        await inspect("still-failed",false)
        await change(page,{fault:[]})
        await reload(page)
        if (!chosen) {
          await inspect("both",false)
          for (const cancel of [true,false]) {
            await page.evaluate(()=>{
              const p = (window as any).proof
              p.choice = p.plugin.pathManager.resolveGroupFolderPath("log")
            })
            const pick = page.locator('button[data-folder-choice="Log"]')
            await expect(pick).toBeVisible()
            await (cancel?page.locator(".modal-container button.mod-cancel"):pick).click()
            expect(await page.evaluate(async ()=>(window as any).proof.choice)).toBe(cancel?null:LOG_REL)
            if (cancel) await inspect("cancel",false)
          }
        }
        await inspect("confirmed",true)
        await reload(page)
        await inspect("again",true)
        return
      }
      if (scenario==="fresh") {
        expect(first.rows.length).toBe(2)
        expect(first.disk.task).toBe("Task")
        expect(first.disk.log).toBe("Log")
        expect(first.stats.loadTasks).toBe(1)
        expect(first.stats.writes).toBe(1)
        return
      }
      if (scenario==="board") {
        expect(first.cards).toContain("Course")
        expect(first.disk.project).toBe("Project")
        return
      }
      if (scenario==="retry") {
        expect(first.stats.lists.some((x:any)=>x.file===project && x.injected==="EIO")).toBe(true)
        expect(first.disk.project).toBe("Project")
        await detach(page,board)
        await change(page,{fault:[]})
        await display(page,board)
        await sleep(1400)
        const retried = await snapshot("board-reopened")
        expect(retried.disk.project).toBe("Projects")
        expect(retried.cards).toContain("Course")
        await display(page,today)
      }
      await expect(taskRow(page,task+"/Sample.md")).toBeVisible()
      const rename = async (root:string) => page.evaluate(async root=>{
        const v = window.app.vault as any
        await v.rename(v.getAbstractFileByPath(root),root+"s")
      },root)
      async function saveBoth(plural:boolean) {
        const expected = [task,project].map(root=>root+(plural?"s":""))
        for (const [i,type] of [today,board].entries()) {
          await detach(page,type)
          await display(page,type)
          const result = await page.evaluate(async ({type,day,i})=>{
            const view = (window as any).proof.views[type]
            try {
              if (i) await view.boardService.createProject({title:"SavedCard",status:"todo"})
              else await view.taskCreationService.createTaskFile("SavedTask",day,undefined,{basename:"SavedTask"})
              return "saved"
            } catch (error) {return (error as Error).name}
          },{type,day,i})
          await sleep(900)
          const target = expected[i]+(i?"/SavedCard.md":"/SavedTask.md")
          emit("save",{type,result,target,exists:fs.existsSync(file(target))})
          await snapshot("after-save")
          expect.soft(fs.existsSync(file(target))).toBe(true)
        }
      }
      if (scenario==="settled") {
        await display(page,board)
        await page.evaluate(()=>{
          window.dispatchEvent(new Event("beforeunload"))
          window.dispatchEvent(new Event("pageshow"))
        })
        await snapshot("synthetic-settled")
        await saveBoth(false)
        await detach(page,board)
        await display(page,board)
        await snapshot("board-after-write")
        return
      }
      if (["close","synthetic","control","closed-load","dispose"].includes(scenario)) {
        await display(page,board)
        await expect(page.locator(".project-board-card__title").first()).toBeVisible()
        await detach(page,today)
        await change(page,{pauseLoad:true})
        await display(page,today,false)
        await page.waitForFunction(()=>(window as any).proof.release.length>0,undefined,{timeout:7000})
        const blocked = await snapshot("initial-load-blocked")
        function expectInactive(value:typeof blocked) {
          for (const field of ["setupEventListeners","keyboardInit","renameRegistrations","todayDraws"]) {
            expect.soft(value.stats[field],field).toBe(blocked.stats[field])
          }
          expect.soft(value.stats.saves).toEqual(blocked.stats.saves)
          expect.soft(value.disk).toEqual(blocked.disk)
        }
        if (scenario==="closed-load" || scenario==="dispose") {
          if (scenario==="closed-load") await detach(page,today)
          else await page.evaluate(()=>(window as any).proof.plugin.pathManager.dispose())
          const stopped = await snapshot("stopped")
          if (scenario==="closed-load") expect(stopped.stats["close:"+today]).toBe(blocked.stats["close:"+today]+1)
          else expect(stopped.canVerify).toBe(false)
          await resume(page)
          await sleep(1700)
          const late = await snapshot("late-load")
          expect(late.stats.loadTasks).toBe(blocked.stats.loadTasks+1)
          expectInactive(late)
          await page.evaluate(()=>{window.dispatchEvent(new Event("pageshow"))})
          await sleep(1200)
          expectInactive(await snapshot("late-pageshow"))
          return
        }
        if (scenario==="close") {
          let dialogs = 0
          page.on("dialog",()=>{dialogs++})
          await page.evaluate(()=>{
            const fs = (window as any).require("fs")
            const dest = (window.app.vault as any).adapter.basePath+"/.events"
            for (const name of ["beforeunload","pageshow","pagehide","unload"]) {
              window.addEventListener(name,event=>{
                if (name==="beforeunload") event.preventDefault()
                fs.appendFileSync(dest,JSON.stringify({name,trusted:event.isTrusted,prevented:event.defaultPrevented})+"\n")
              },true)
            }
            setTimeout(()=>window.close(),10)
          })
          await sleep(3500)
          const alive = !page.isClosed() && await page.evaluate(()=>!!(window as any).proof).catch(()=>false)
          emit("window.close",{alive,dialogs,events:fs.existsSync(file(".events"))?read(".events"):""})
          if (!alive) return
          await resume(page)
        } else if (scenario==="control") {
          await resume(page)
        } else {
          await page.evaluate(()=>{window.dispatchEvent(new Event("beforeunload"))})
          await resume(page)
          await sleep(1000)
          const leaving = await snapshot("synthetic-leaving")
          expect(leaving.stats.loadTasks).toBe(blocked.stats.loadTasks+1)
          expectInactive(leaving)
          await page.evaluate(()=>{window.dispatchEvent(new Event("pageshow"))})
        }
        await sleep(1200)
        const after = await snapshot("survived")
        expect.soft(after.stats.setupEventListeners-blocked.stats.setupEventListeners).toBe(1)
        expect.soft(after.stats.renameRegistrations-blocked.stats.renameRegistrations).toBe(3)
        if (scenario==="synthetic") expect.soft(after.stats.todayDraws-blocked.stats.todayDraws).toBe(1)
        const row = taskRow(page,task+"/Sample.md")
        await expect.soft(row).toBeVisible()
        if (await row.isVisible()) {
          await row.click({position:{x:3,y:3},timeout:3000})
          const selected = await row.evaluate(el=>el.classList.contains("keyboard-selected"))
          await page.evaluate(()=>{
            const p = (window as any).proof
            p.stats.keyEvents = 0
            window.addEventListener("keydown", e=>{
              if (e.isTrusted && e.code==="KeyY") p.stats.keyEvents++
            },true)
          })
          await page.keyboard.press("Control+Shift+y")
          await sleep(800)
          const keys = await snapshot("after-keys")
          const key = {selected,commands:(keys.stats.keyboardCommand??0)-(after.stats.keyboardCommand??0),
            visibleDelta:keys.rows.length-after.rows.length,events:keys.stats.keyEvents}
          emit("keystroke",key)
          expect.soft(key).toEqual({selected:true,commands:1,visibleDelta:1,events:1})
        }
        await rename(task)
        await sleep(2100)
        const renamed = await snapshot("rename-after-exit")
        emit("resume-delta",{keyboardInit:after.stats.keyboardInit-first.stats.keyboardInit,
          reloads:renamed.stats.reloadTasksAndRestore-after.stats.reloadTasksAndRestore,
          renameEvents:(renamed.stats.handleFileRename??0)-(after.stats.handleFileRename??0)})
        expect.soft(after.stats.keyboardInit-first.stats.keyboardInit).toBe(1)
        const events = renamed.stats.renames.slice(after.stats.renames.length)
        expect.soft(events.filter(([from,to]:string[])=>from===task && to===task+"s")).toHaveLength(1)
        expect.soft(renamed.stats.saves.length-after.stats.saves.length).toBe(1)
        expect.soft(renamed.disk.task).toBe("Tasks")
        expect.soft(renamed.rows).toContain(task+"s/Sample.md")
        await rename(project)
        await saveBoth(true)
        return
      }
      if (scenario==="late") {
        await detach(page,today)
        await rename(task)
        await rename(project)
        await change(page,{delay:[task,project]})
        for (const type of [today,board]) {
          await display(page,type,false)
          await page.waitForFunction(()=>(window as any).proof.release.length>0,undefined,{timeout:6000})
          await snapshot("waiting-"+type)
          await detach(page,type)
          await sleep(300)
          const closed = await snapshot("detached-"+type)
          await resume(page)
          await sleep(1700)
          const late = await snapshot("released-"+type)
          expect.soft(late.stats.saves).toEqual(closed.stats.saves)
          expect.soft(late.stats.renderTaskList).toBe(closed.stats.renderTaskList)
          expect.soft(late.stats.boardDraws).toBe(closed.stats.boardDraws)
          expect.soft(late.disk).toEqual(first.disk)
          await change(page,{delay:[project]})
        }
        return
      }
      if (scenario==="arrival") {
        await page.evaluate(async ({task,project,card,day})=>{
          const v = window.app.vault as any
          for (const root of [task,project]) {
            await v.rename(v.getAbstractFileByPath(root),root+"Offline")
            await v.createFolder(root+"s")
          }
          await v.create(project+"s/Incoming.md",card)
          await v.create(task+"s/Incoming.md",'---\ntags: [task]\ntarget_date: "'+day+'"\n---\n')
        },{task,project,card,day})
      } else {
        if (scenario==="retry") await change(page,{fault:[task]})
        await rename(task)
        if (scenario!=="retry") await rename(project)
      }
      await sleep(2100)
      const live = await snapshot("live")
      if (scenario==="retry") {
        expect(live.stats.lists.some((x:any)=>x.file===task && x.injected==="EIO")).toBe(true)
        expect(live.disk.task).toBe("Task")
        await change(page,{fault:[]})
        await reload(page)
        await sleep(1500)
      }
      const result = await snapshot("today-ready")
      expect.soft(result.disk.task).toBe("Tasks")
      expect.soft(result.rows).toContain(task+"s/"+(scenario==="arrival"?"Incoming":"Sample")+".md")
      await display(page,board)
      await sleep(1500)
      const opened = await snapshot("board-ready")
      expect.soft(opened.disk.project).toBe("Projects")
      expect.soft(opened.cards).toContain(scenario==="arrival"?"Incoming":"Course")
      await saveBoth(true)
    } finally {
      if (!s.page.isClosed()) await snapshot("end").catch(()=>undefined)
      await s.close()
      emit("closed",{errors:s.errors.length})
    }
  })
}
