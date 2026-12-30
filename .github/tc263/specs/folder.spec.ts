import fs from "node:fs"
import path from "node:path"
import { test, expect } from "../../fixtures"
import { project, data, note, change, openProject, button } from "./common"
import { PLUGIN_ID } from "../../helpers/aiTask"
import { record, step } from "./trace"

const old = "TaskChute/Project/Other.md"
const body = note + "## Log\n- [[2026-01-05]]\n    - 💬 18:10 Earlier\n"
test.use({seedVault: {
  [project]: body, [old]: note,
  [data]: JSON.stringify({ dayCommentsEnabled: false, defaultReminderMinutes: 37 }),
}})
test("a held project choice survives saving today and two restarts", async ({obsidian}) => {
  const file = (name: string) => fs.readFileSync(path.join(obsidian.vaultDir, name), "utf8")
  const saved = () => JSON.parse(file(data)) as {dayCommentsEnabled:boolean,defaultReminderMinutes:number,projectCommentsEnabled?:boolean,folderNames:{project:string}}
  const check = async (expected: boolean | undefined) => {
    await expect.poll(() => {
      const s = saved()
      return [s.dayCommentsEnabled, s.defaultReminderMinutes, Object.hasOwn(s,"projectCommentsEnabled"), s.projectCommentsEnabled]
    }).toEqual([true, 37, expected !== undefined, expected])
    record("settingsMatch", { value: expected ?? "unset", notes: file(old) === note && file(project) === body })
    expect(file(old)).toBe(note)
    expect(file(project)).toBe(body)
  }
  type Plugin = {settings:{projectCommentsEnabled?:boolean}, saveSettings(): Promise<void>, pathManager: {
    getProjectFolderPath(): string | null
    chooseFolderName(kind: string, name: string): Promise<string>
  }}
  await expect.poll(() => obsidian.page.evaluate(id =>
    (window.app.plugins.plugins[id] as Plugin).pathManager.getProjectFolderPath(), PLUGIN_ID)).toBeNull()
  await change(obsidian.page, "dayCommentsEnabled", true)
  await check(undefined)
  step("choose")
  const chosen = await obsidian.page.evaluate(id =>
    (window.app.plugins.plugins[id] as Plugin).pathManager.chooseFolderName("project", "Projects"), PLUGIN_ID)
  expect(chosen).toBe("TaskChute/Projects")
  expect(saved().folderNames.project).toBe("Projects")
  await check(undefined)
  step("restart-after-choice")
  await obsidian.reopen()
  await expect.poll(() => obsidian.page.evaluate(id =>
    (window.app.plugins.plugins[id] as Plugin).settings.projectCommentsEnabled, PLUGIN_ID)).toBe(true)
  await check(undefined)
  await openProject(obsidian.page)
  await expect(obsidian.page.locator(button)).toBeVisible()
  step("next-save")
  await obsidian.page.evaluate(id => (window.app.plugins.plugins[id] as Plugin).saveSettings(), PLUGIN_ID)
  await check(true)
  await change(obsidian.page, "projectCommentsEnabled", false)
  await check(false)
  step("restart-after-off")
  await obsidian.reopen()
  await openProject(obsidian.page)
  await expect(obsidian.page.locator(button)).toBeHidden()
  await check(false)
})
