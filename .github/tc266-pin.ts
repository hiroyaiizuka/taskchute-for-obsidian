import fs from "node:fs"
import path from "node:path"
import { isDeepStrictEqual as same } from "node:util"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, enableAiTasks, openTaskChute, showBoard } from "../../helpers/aiTask"
import { writeFakeAgent } from "../../helpers/fakeAgent"
import { launchObsidian } from "../../obsidian/tc266-pin-launch"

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

test("tc266 pin retention with pending folders", async ({home}, info) => {
  if (!home || !process.env.TASKCHUTE_E2E_OBSIDIAN) throw Error("isolation required")
  const cli = writeFakeAgent(home).cli
  const watches: fs.FSWatcher[] = []
  let writes = 0
  const options = {
    workDir: info.outputPath("sample"), home, language: "en" as const, seedVault,
    obsidianExecutable: process.env.TASKCHUTE_E2E_OBSIDIAN,
    ldLibraryPath: process.env.TASKCHUTE_E2E_LD_LIBRARY_PATH ?? "",
    appAsar: process.env.TASKCHUTE_E2E_APP_ASAR ?? "",
    observe(vault: string) {
      for (const dir of dirs) watches.push(fs.watch(path.join(vault, dir), () => { writes++ }))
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
  const verify = async (stage: string, projectChosen: boolean, pinned: boolean, taskChosen: boolean) => {
    const pins = pinned ? [...initialPins, active] : initialPins
    const names = { ...initialNames, ...(projectChosen && {project:"Project"}), ...(taskChosen && {task:"Task"}) }
    const expected = {...existing, pinnedProjects:pins, folderNames:names}
    const intact = (value: Record<string,unknown>) => Object.entries(expected).every(([k,v]) => same(value[k],v))
    const diskMatches = () => {
      try { return intact(JSON.parse(read(data))) } catch { return false }
    }
    expect(intact({...expected,pinnedProjects:pins.slice(1)})).toBe(false)
    expect(intact({...expected,folderNames:{...names, log:"Log"}})).toBe(false)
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
      destinations: same(memory.paths,[projectChosen ? root+"Project" : null, taskChosen ? root+"Task" : null, null]),
      originalBytes: Object.entries(notes).every(([file,content]) => read(file) === content),
      inventory: dirs.every(dir => same(fs.readdirSync(path.join(s.vaultDir,dir)).sort(),
        Object.keys(notes).filter(file => path.dirname(file) === dir).map(file => path.basename(file)).sort())),
      watched: watches.length, writes, exceptions: s.errors.length,
      ...diagnostics.sample(s.consoleLines),
      visibleProjects: await rows(s.page).count(), visibleCards: await cards(s.page).count(),
    }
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
  } finally {
    await s.close()
    for (const watch of watches) watch.close()
    record("closed",{writes,exceptions:s.errors.length,...diagnostics.sample(s.consoleLines)})
    expect([writes,s.errors.length]).toEqual([0,0])
  }
  diagnostics.finish()
})
