import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { PLUGIN_ID } from "../../helpers/aiTask"
import { project, data, note } from "./common"

export const texts = ["Opens on 1/31", "Outline ready"]
export const notes = {
  [project]: note + "## Log\n- [[2026-01-05]]\n    - 💬 18:10 Opens on 1/31\n    - 💬 18:15 Outline ready\n",
  "TaskChute/Review/One.md": "Sample review\n",
}
export const expected = (projectCommentsEnabled: boolean) => ({ defaultReminderMinutes: 37, dayCommentsEnabled: true, projectCommentsEnabled })
export const seed = { ...notes, [data]: JSON.stringify(expected(false)) }
export function intact(vault: string) {
  return Object.entries(notes).every(([name, content]) => fs.readFileSync(path.join(vault,name),"utf8") === content)
}
export function disk(vault: string) {
  const s = JSON.parse(fs.readFileSync(path.join(vault, data),"utf8")) as { defaultReminderMinutes:number,dayCommentsEnabled:boolean,projectCommentsEnabled:boolean,folderNames?:{review:string} }
  return { defaultReminderMinutes:s.defaultReminderMinutes, dayCommentsEnabled:s.dayCommentsEnabled,
    projectCommentsEnabled:s.projectCommentsEnabled, review:s.folderNames?.review === "Review" }
}
export function read(page: Page) {
  return page.evaluate(async id => {
    type Values = {defaultReminderMinutes?: number, dayCommentsEnabled?: boolean, projectCommentsEnabled?: boolean, folderNames?:{review?: string}}
    const plugin = window.app.plugins.plugins[id] as {settings:Values,loadData():Promise<Values>}
    const sample = (s:Values) => ({defaultReminderMinutes:s?.defaultReminderMinutes,dayCommentsEnabled:s?.dayCommentsEnabled,
      projectCommentsEnabled:s?.projectCommentsEnabled,review:s?.folderNames?.review==="Review"})
    console.info("tc263:loadStart")
    const reread = await plugin.loadData()
    console.info("tc263:loadEnd")
    return {live:sample(plugin.settings),reread:sample(reread)}
  }, PLUGIN_ID)
}
