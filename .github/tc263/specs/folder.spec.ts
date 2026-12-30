import fs from "node:fs"
import path from "node:path"
import { test, expect } from "../../fixtures"
import { project, data, note, change, openProject, button, panel } from "./common"
import { PLUGIN_ID } from "../../helpers/aiTask"
import { readJsonFile } from "../../helpers/readJsonFile"
import { record, step } from "./trace"

const old = "TaskChute/Project/Other.md"
const body = note + "## Log\n- [[2026-01-05]]\n    - 💬 18:10 Earlier\n"
const observer = "tc263-folders"
const selected = "TaskChute/Projects"
test.use({seedVault: {
  [project]: body, [old]: note,
  [data]: JSON.stringify({ dayCommentsEnabled: false, defaultReminderMinutes: 37,
    folderNames: { task:"Tasks", log:"Logs", review:"Reviews", goal:"Goals" } }),
  ".obsidian/community-plugins.json": JSON.stringify([observer, PLUGIN_ID]),
  [".obsidian/plugins/" + observer + "/manifest.json"]: JSON.stringify({
    id:observer, name:"Folder observer", author:"Test", version:"1.0.0", minAppVersion:"1.0.0", description:"Disposable",
  }),
  [".obsidian/plugins/" + observer + "/main.js"]: fs.readFileSync(path.join(__dirname,"folder-observer.cjs"),"utf8"),
}})

interface Settings {
  projectCommentsEnabled?: boolean
  dayCommentsEnabled: boolean
  defaultReminderMinutes: number
  folderNames: {project?: string}
}
interface Entry {
  event: string
  before?: string | null
  folder: string | null
  result?: string | null
  enabled: boolean | null
  flushing?: boolean
}

test("two populated folders keep their notes and the explicit off across restarts", async ({obsidian}) => {
  const file = (name: string) => fs.readFileSync(path.join(obsidian.vaultDir, name), "utf8")
  const saved = () => readJsonFile<Settings>(path.join(obsidian.vaultDir, data))
  const events = () => obsidian.page.evaluate(() =>
    (window as Window & {tc263Folders?:Entry[]}).tc263Folders ?? [])
  const live = () => obsidian.page.evaluate(id =>
    (window.app.plugins.plugins[id] as {settings:Settings}).settings.projectCommentsEnabled, PLUGIN_ID)
  const check = async (day: boolean, value: boolean | undefined) => {
    await expect.poll(async () => {
      const s = await saved()
      return [s.folderNames.project, s.dayCommentsEnabled, s.defaultReminderMinutes,
        Object.hasOwn(s,"projectCommentsEnabled"), s.projectCommentsEnabled]
    }).toEqual(["Projects", day, 37, value !== undefined, value])
    record("settingsMatch", {day, value:value ?? "unset", oldIntact:file(old) === note, postIntact:file(project) === body})
    expect(file(old)).toBe(note)
    expect(file(project)).toBe(body)
  }

  step("two-populated-folders")
  try {
    await expect.poll(async () => (await events()).some(e => e.event === "startup")).toBe(true)
    await expect.poll(async () => (await saved()).folderNames.project).toBe("Projects")
    const trace = await events()
    expect(trace[0]).toMatchObject({event:"initial", folder:null, enabled:null})
    expect(trace.find(e => e.event === "before-selection")).toMatchObject({
      populated:true, before:null, folder:null, enabled:null, result:null, nested:0,
    })
    expect(trace.find(e => e.event === "ordinary" && e.before === null && e.folder !== null))
      .toMatchObject({ready:true, result:selected, folder:"Projects"})
    const startup = trace.filter(e => e.event === "startup")
    expect(startup).toHaveLength(1)
    const remembered = startup[0].before === "Projects"
    expect(startup[0]).toMatchObject({populated:true, before:remembered ? "Projects" : null,
      folder:remembered ? "Projects" : null, result:remembered ? selected : null, nested:0})
    const initial = remembered ? true : undefined
    await expect.poll(live).toBe(initial)
    const writes = (await events()).filter(e => e.event === "saveSettings" || e.event === "saveData")
    expect(writes.map(e => e.event)).toEqual(["saveSettings","saveData"])
    for (const write of writes) expect(write).toMatchObject({flushing:true, folder:"Projects"})
    expect(writes[1].enabled).not.toBe(false)
    if (!remembered) expect(writes[1].enabled).toBeNull()
    await check(false, writes[1].enabled ?? undefined)
    await change(obsidian.page, "dayCommentsEnabled", true)
    await check(true, initial)
  } finally {
    record("firstLaunch", {events:await events()})
  }

  step("restart-after-ordinary-save")
  await obsidian.reopen()
  await expect.poll(live).toBe(true)
  await openProject(obsidian.page)
  await expect(obsidian.page.locator(button)).toBeVisible()
  await obsidian.page.locator(button).click()
  await expect(obsidian.page.locator(panel + " .taskchute-comment-text")).toHaveText("Earlier")
  record("secondLaunch", {events:await events()})
  await change(obsidian.page, "projectCommentsEnabled", false)
  await check(true, false)

  step("restart-after-off")
  await obsidian.reopen()
  await openProject(obsidian.page)
  await expect(obsidian.page.locator(button)).toHaveJSProperty("hidden", true)
  expect(await live()).toBe(false)
  await check(true, false)
})
