import fs from "node:fs"
import { SourceMap } from "node:module"
import path from "node:path"
import { isDeepStrictEqual as same } from "node:util"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, enableAiTasks, openTaskChute, showBoard } from "../../helpers/aiTask"
import { writeFakeAgent } from "../../helpers/fakeAgent"
import { launchObsidian } from "../../obsidian/tc266-source-launch"

const data = ".obsidian/plugins/" + PLUGIN_ID + "/data.json"
const root = "TaskChute/"
const active = root + "Project/Alpha.md"
const prior = root + "Project/Zulu.md"
const hidden = root + "Projects/Other.md"
const wanted = root + "Task/Selected.md"
const task = (id: string) => "---\ntags: [task]\ntaskId: tc-task-" + id + "\nproject_path: " + active + "\n---\n"
const notes: Record<string,string> = {
  [active]: "---\nstatus: todo\n---\nA\n",
  [prior]: "---\nstatus: todo\n---\nB\n",
  [hidden]: "---\nstatus: todo\n---\nC\n",
  [wanted]: task("one"),
  [root + "Tasks/Excluded.md"]: task("two"),
  [root + "Log/First.md"]: "D\n",
  [root + "Logs/Second.md"]: "E\n",
}
const dirs = [...new Set(Object.keys(notes).map(file => path.dirname(file)))]
const existing = { defaultReminderMinutes: 37, dayCommentsEnabled: true, projectBoardView: "board" }
const initialPins = [prior, hidden]
const initialNames = { review: "Reviews", goal: "Goals" }
const seedVault = {
  ...notes,
  [data]: JSON.stringify({ ...existing, folderNames: initialNames, pinnedProjects: initialPins }),
}
function record(stage: string, checks: Record<string,boolean | number>) {
  fs.appendFileSync(process.env.TC266_PROOF!, JSON.stringify({stage, ...checks}) + "\n")
}
// Numeric source references are the 1-based TypeScript file index and line in the fixed tree.
function traceWarnings() {
  const files = fs.readFileSync(process.env.TC266_SOURCES!, "utf8").trim().split("\n")
  const map = new SourceMap(JSON.parse(fs.readFileSync("main.js.map","utf8")))
  const sites = files.flatMap((file, index) => {
    const text = fs.readFileSync(file, "utf8")
    return [...text.matchAll(/console\.warn\(\s*(["'])(.+?)\1/g)].flatMap(m =>
      m[2].length < 8 ? [] : [{label:m[2], site:[index+1,text.slice(0,m.index).split("\n").length]}])
  })
  type Frames = number[][]
  const location = ([line,col]:number[], offset:number) => {
    const entry = map.findEntry(line-1+offset,col-1)
    return [files.indexOf(entry.originalSource)+1,entry.originalLine+1]
  }
  const events: {kind:number; repeat:boolean; thrown:Frames; emitted:Frames}[] = []
  let consumed = 0
  return {
    async install(page:Page) {
      await page.exposeFunction("tc266Observe", (event:typeof events[number]) => { events.push(event) })
      await page.addInitScript(() => {
        const saved = console.warn
        const seen = new WeakSet()
        const frames = (stack = "") => stack.split("\n").slice(1).flatMap(line => {
          const match = /plugin:taskchute-plus:(\d+):(\d+)/.exec(line)
          return match ? [[Number(match[1]),Number(match[2])]] : []
        })
        console.warn = function(...args) {
          saved.apply(this,args)
          const error = args.find(value => value?.name === "AmbiguousFolderError")
          if (!error) return
          const repeat = seen.has(error)
          seen.add(error)
          void (window as any).tc266Observe({
            kind:["task","project","log","review","goal"].indexOf(error.kind)+1,
            repeat, thrown:frames(error.stack), emitted:frames(new Error().stack),
          })
        }
      })
    },
    report(stage:string, lines:string[]) {
      const warnings = lines.filter(line => line.startsWith("[warning]") && line.includes("AmbiguousFolderError"))
      const labels = warnings.slice(consumed).map(line => sites.filter(s => line.includes(s.label)).map(s => s.site))
      consumed = warnings.length
      const traces = events.splice(0).map(({kind,repeat,thrown,emitted}) => {
        const offset = [0,-1,-2,-3,1,2].find(delta => thrown.some(frame => {
          const [id,n] = location(frame,delta)
          return files[id-1] === "src/services/PathService.ts" && (n===163 || n===327)
        }))
        const mapped = (frames:Frames) => frames.map(pair => location(pair,offset ?? 0)).filter(([id])=>id>0)
        return {kind:Number.isInteger(kind) && kind>=0 && kind<=5 ? kind : 0,repeat:repeat===true,calibrated:offset!==undefined,thrown:mapped(thrown),emitted:mapped(emitted)}
      })
      fs.appendFileSync(process.env.TC266_PROOF!, JSON.stringify({stage,labels,traces})+"\n")
    },
  }
}

function folderDiagnostics() {
  let failed = false
  return {
    sample(lines: string[]) {
      const counts: Record<string, number> = { ambiguousErrors: 0 }
      for (const line of lines) {
        if (!line.includes("AmbiguousFolderError")) continue
        const kind = /^\[(warning|log|info|debug|error|pageerror)\]/.exec(line)?.[1] ?? "other"
        counts[kind] = (counts[kind] ?? 0) + 1
        counts.ambiguousErrors++
      }
      if (counts.ambiguousErrors !== 0) failed = true
      return counts
    },
    finish() {
      if (failed) throw new Error("Expected zero AmbiguousFolderError lines at every stage")
    },
  }
}
const rows = (page: Page) => page.locator(".bot-view:visible .bot-view__row[data-project]")
const cards = (page: Page) => page.locator(".bot-view:visible .project-screen__card")
async function open(page: Page) {
  await openTaskChute(page)
  await page.locator('.taskchute-view-root [data-screen="bots"]').click()
  await expect(page.locator(".bot-view:visible .bot-view__heading").first()).toBeVisible()
}
async function menu(page: Page, title: string) {
  const row = rows(page).filter({hasText:"Alpha"})
  await row.hover()
  await row.locator(".bot-view__more").click()
  await page.locator(".menu .menu-item", {hasText:title}).click()
}
async function assertRows(page: Page, pinned: boolean) {
  await expect(rows(page)).toHaveCount(2)
  const actual = await rows(page).evaluateAll(items => items.map(item => [
    item.getAttribute("data-project"), item.getAttribute("data-pinned") === "true",
  ]))
  expect(same(actual, pinned ? [[active,true],[prior,true]] : [[prior,true],[active,false]])).toBe(true)
}
async function closeViews(page: Page) {
  await page.evaluate(async () => {
    await window.app.workspace.detachLeavesOfType("taskchute-bot")
    await window.app.workspace.detachLeavesOfType("taskchute-view")
  })
}

test("tc266 warning origins and log selection", async ({home}, info) => {
  if (!home || !process.env.TASKCHUTE_E2E_OBSIDIAN) throw Error("isolation required")
  const cli = writeFakeAgent(home).cli
  const watches: fs.FSWatcher[] = []
  const trace = traceWarnings()
  let writes = 0
  let selectedWrites = 0
  let allowSelected = false
  const options = {
    workDir: info.outputPath("sample"), home, language: "en" as const, seedVault,
    obsidianExecutable: process.env.TASKCHUTE_E2E_OBSIDIAN,
    ldLibraryPath: process.env.TASKCHUTE_E2E_LD_LIBRARY_PATH ?? "",
    appAsar: process.env.TASKCHUTE_E2E_APP_ASAR ?? "",
    trace: trace.install,
    observe(vault: string) {
      for (const dir of dirs) watches.push(fs.watch(path.join(vault, dir), (_,file) => {
        if (allowSelected && dir === root+"Log" && file && !(dir+"/"+file in notes)) selectedWrites++
        else writes++
      }))
    },
  }
  const s = await launchObsidian(options)
  const diagnostics = folderDiagnostics()
  const read = (file: string) => fs.readFileSync(path.join(s.vaultDir, file), "utf8")
  const prepare = async () => {
    await s.page.setViewportSize({width:1440, height:900})
    await s.page.waitForFunction(paths => paths.every(p =>
      !!(window.app as any).metadataCache.getCache(p)?.frontmatter),
      Object.keys(notes).filter(p => !p.startsWith(root+"Log")))
    await enableAiTasks(s.page, cli)
    await showBoard(s.page, "human")
  }
  const verify = async (stage: string, projectChosen: boolean, pinned: boolean, taskChosen: boolean, logChosen=false) => {
    const pins = pinned ? [...initialPins, active] : initialPins
    const names = { ...initialNames, ...(projectChosen && {project:"Project"}), ...(taskChosen && {task:"Task"}), ...(logChosen && {log:"Log"}) }
    const expected = {...existing, pinnedProjects:pins, folderNames:names}
    const intact = (value: Record<string,unknown>) => Object.entries(expected).every(([k,v]) => same(value[k],v))
    const diskMatches = () => {
      try { return intact(JSON.parse(read(data))) } catch { return false }
    }
    expect(intact({...expected,pinnedProjects:pins.slice(1)})).toBe(false)
    expect(intact({...expected,folderNames:{...names, log:logChosen ? "Logs" : "Log"}})).toBe(false)
    await expect.poll(diskMatches).toBe(true)
    const memory = await s.page.evaluate(({id,keys}) => {
      const p = (window.app.plugins.plugins[id] as any)
      return {
        fields: Object.fromEntries(keys.map(k => [k,p.settings[k]])),
        paths: ["project","task","log"].map(k => p.pathManager.peekGroupFolderPath(k)),
      }
    }, {id:PLUGIN_ID,keys:Object.keys(expected)})
    const checks = {
      settings: intact(memory.fields) && diskMatches(),
      destinations: same(memory.paths,[projectChosen ? root+"Project" : null, taskChosen ? root+"Task" : null, logChosen ? root+"Log" : null]),
      originalBytes: Object.entries(notes).every(([file,content]) => read(file) === content),
      inventory: dirs.every(dir => (logChosen && dir === root+"Log") || same(fs.readdirSync(path.join(s.vaultDir,dir)).sort(),
        Object.keys(notes).filter(file => path.dirname(file) === dir).map(file => path.basename(file)).sort())),
      watched: watches.length, writes, selectedWrites, exceptions: s.errors.length,
      ...diagnostics.sample(s.consoleLines),
      visibleProjects: await rows(s.page).count(), visibleCards: await cards(s.page).count(),
    }
    trace.report(stage,s.consoleLines)
    record(stage,checks)
    expect(checks).toMatchObject({settings:true,destinations:true,originalBytes:true,inventory:true,watched:6,writes:0,exceptions:0})
  }
  try {
    await prepare()
    const page = s.page
    await open(page)
    await expect(rows(page)).toHaveCount(0)
    await verify("held",false,false,false)
    await page.evaluate(id => {
      const plugin = (window.app.plugins.plugins[id] as any)
      ;(window as any).pendingProject = plugin.pathManager.resolveGroupFolderPath("project")
    },PLUGIN_ID)
    await page.locator('button[data-folder-choice="Project"]').click()
    await page.evaluate(async () => { await (window as any).pendingProject })
    await closeViews(page)
    await open(page)
    await assertRows(page,false)
    await verify("project-chosen",true,false,false)
    await menu(page,"Pin")
    await assertRows(page,true)
    await verify("pin-added",true,true,false)
    await menu(page,"View details")
    await expect(page.locator(".bot-view:visible .project-screen__column")).toHaveCount(4)
    await expect(cards(page)).toHaveCount(0)
    await verify("details-held",true,true,false)

    const choose = page.locator('button[data-folder-choice="Task"]')
    const confirm = page.locator(".taskchute-confirm-modal--destructive")
    await menu(page,"Delete")
    await expect(choose).toBeVisible()
    await expect(confirm).toHaveCount(0)
    await page.locator(".modal-container button.mod-cancel").click()
    await expect(choose).toHaveCount(0)
    await expect(confirm).toHaveCount(0)
    await assertRows(page,true)
    await verify("folder-cancelled",true,true,false)
    await menu(page,"Delete")
    await choose.click()
    await expect(confirm.locator(".modal-description")).toHaveText(/:\s*1$/)
    await confirm.locator("button.mod-cancel").click()
    await expect(confirm).toHaveCount(0)
    await assertRows(page,true)
    await verify("delete-cancelled",true,true,true)
    await closeViews(page)
    await s.reopen()
    await prepare()
    await open(s.page)
    await assertRows(s.page,true)
    await menu(s.page,"View details")
    await expect(cards(s.page)).toHaveCount(1)
    expect(await cards(s.page).first().getAttribute("data-path") === wanted).toBe(true)
    await verify("reopened",true,true,true)
    await menu(s.page,"Unpin")
    await assertRows(s.page,false)
    await verify("pin-removed",true,false,true)

    // Resolve only the remaining log choice, then use the same views on a fresh start.
    await s.page.evaluate(id => {
      const p = window.app.plugins.plugins[id] as any
      ;(window as any).pendingLog = p.pathManager.resolveGroupFolderPath("log")
    },PLUGIN_ID)
    const log = s.page.locator('button[data-folder-choice="Log"]')
    await expect(log).toBeVisible()
    await verify("log-prompt",true,false,true)
    await s.page.evaluate(() => {
      const view = window.app.workspace.getLeavesOfType("taskchute-view")[0].view as any
      const reconciler = view.executionLogService.logReconciler
      const pruner = reconciler.backupPruner
      const counts = (window as any).tc266Resume = {backupLookups:0, inboxLookups:0}
      const roots = pruner.getBackupRoots.bind(pruner)
      pruner.getBackupRoots = () => {
        const result = roots()
        counts.backupLookups++
        return result
      }
      const inboxes = reconciler.getDeltaInboxPaths.bind(reconciler)
      reconciler.getDeltaInboxPaths = () => {
        const result = inboxes()
        counts.inboxLookups++
        return result
      }
    })
    allowSelected = true
    await log.click()
    await s.page.evaluate(async () => {
      await (window as any).pendingLog
      const view = window.app.workspace.getLeavesOfType("taskchute-view")[0].view as any
      await view.taskReloadCoordinator.settled()
    })
    const resume = await s.page.evaluate(() => (window as any).tc266Resume)
    record("resume",resume)
    expect(resume.backupLookups).toBeGreaterThan(0)
    expect(resume.inboxLookups).toBeGreaterThan(0)
    await s.page.evaluate(async () => {
      const view = window.app.workspace.getLeavesOfType("taskchute-view")[0].view as any
      await view.dayStateManager.addCommentTo(view.getCurrentDateString(),{text:"sample sentinel"})
    })
    const persisted = () => fs.readdirSync(path.join(s.vaultDir, root+"Log")).some(file => {
      if (!file.endsWith("-state.json")) return false
      try {return read(root+"Log/"+file).includes("sample sentinel")} catch {return false}
    })
    await expect.poll(persisted).toBe(true)
    await verify("log-chosen",true,false,true,true)
    await closeViews(s.page)
    await s.reopen()
    await prepare()
    await open(s.page)
    await assertRows(s.page,false)
    await menu(s.page,"View details")
    await expect(cards(s.page)).toHaveCount(1)
    expect(await cards(s.page).first().getAttribute("data-path") === wanted).toBe(true)
    const restored = await s.page.evaluate(async () => {
      const view = window.app.workspace.getLeavesOfType("taskchute-view")[0].view as any
      await view.taskReloadCoordinator.settled()
      return view.dayStateManager.getComments().some((c:any)=>c.text === "sample sentinel")
    })
    expect(restored && persisted() && selectedWrites>0).toBe(true)
    await verify("resolved-control",true,false,true,true)
  } finally {
    await s.close()
    for (const watch of watches) watch.close()
    trace.report("closed",s.consoleLines)
    record("closed",{writes,selectedWrites,exceptions:s.errors.length,...diagnostics.sample(s.consoleLines)})
    expect([writes,s.errors.length]).toEqual([0,0])
  }
  diagnostics.finish()
})
