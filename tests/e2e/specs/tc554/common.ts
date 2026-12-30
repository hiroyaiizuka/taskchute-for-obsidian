import fs from "node:fs"
import path from "node:path"
import { expect, type Locator, type Page } from "@playwright/test"
import { PLUGIN_ID, openTaskChute, todayKey } from "../../helpers/aiTask"
import { readJsonFile } from "../../helpers/readJsonFile"
import type { ObsidianSession } from "../../obsidian/launch"
import { record, step } from "./trace"

export const data = ".obsidian/plugins/taskchute-plus/data.json"
export const seed = {
  [data]: JSON.stringify({ dayCommentsEnabled: true }),
  "TaskChute/Log/first.md": "First\n",
  "TaskChute/Logs/second.md": "Second\n",
}
export type Folder = "Log" | "Logs"
export const draft = "Finish the outline before lunch"
export const chooser = (p: Page) => p.locator(".taskchute-confirm-modal").filter({ has: p.locator('[data-folder-choice="Log"]') })
export const choice = (p: Page, name: Folder) => chooser(p).locator('[data-folder-choice="' + name + '"]')
export const input = (panel: Locator) => panel.locator("textarea").first()
export const add = (panel: Locator) => panel.locator(".taskchute-comment-composer__add")
export const posts = (panel: Locator) => panel.locator(".taskchute-comment-text")
export async function day(p: Page) {
  const panel = p.locator(".taskchute-view-root .taskchute-day-comments-window")
  if (!await panel.isVisible()) await p.locator(".taskchute-view-root .taskchute-day-comments-button").click()
  await expect(input(panel)).toBeVisible()
  return panel
}
export async function start(s: ObsidianSession) {
  await s.page.setViewportSize({ width: 1280, height: 850 })
  await openTaskChute(s.page)
  return todayKey(s.page)
}
export interface Comment { id: string; text: string; instanceId?: string; deletedAt?: number }
interface Settings { folderNames?: { log?: string } }
export async function saved(s: ObsidianSession) {
  return (await readJsonFile<Settings>(path.join(s.vaultDir, data))).folderNames?.log
}
export async function settings(s: ObsidianSession, folder?: Folder) {
  await expect.poll(async () => {
    const live = await s.page.evaluate(async id => {
      const plugin = window.app.plugins.plugins[id] as { settings: Settings; loadData(): Promise<Settings> }
      return [plugin.settings.folderNames?.log, (await plugin.loadData()).folderNames?.log]
    }, PLUGIN_ID)
    return [...live, await saved(s)]
  }).toEqual([folder, folder, folder])
  record("settings", { folder: folder ?? "undecided" })
}
export async function comments(s: ObsidianSession, date: string, folder: Folder) {
  const file = path.join(s.vaultDir, "TaskChute", folder, date.slice(0, 7) + "-state.json")
  if (!fs.existsSync(file)) return []
  const state = await readJsonFile<{ days: Record<string, { comments?: Comment[] }> }>(file)
  return state.days[date]?.comments ?? []
}
export async function disk(s: ObsidianSession, date: string, folder: Folder, texts: string[]) {
  await expect.poll(async () => (await comments(s, date, folder)).map(c => c.text)).toEqual(texts)
  const rows = await comments(s, date, folder)
  expect(rows.every(c => !!c.id && c.deletedAt === undefined)).toBe(true)
  expect(new Set(rows.map(c => c.id)).size).toBe(texts.length)
  const other = folder === "Log" ? "Logs" : "Log"
  const dir = path.join(s.vaultDir, "TaskChute", other)
  const marker = other === "Log" ? "first.md" : "second.md"
  expect(fs.readdirSync(dir)).toEqual([marker])
  expect(fs.readFileSync(path.join(dir, marker), "utf8")).toBe(other === "Log" ? "First\n" : "Second\n")
  record("disk", { folder, texts })
  return rows
}
export function regression(tag: string, reason: string): never {
  record("regression", { tag, reason })
  throw Error("TC554_REGRESSION_" + tag + " " + reason)
}
export async function retained(panel: Locator, tag: string) {
  await expect(input(panel)).toBeVisible()
  if (await input(panel).inputValue() !== draft || await posts(panel).count() !== 0) {
    regression(tag, "draft lost or comment already visible")
  }
  await expect(input(panel)).toHaveValue(draft)
  await expect(posts(panel)).toHaveCount(0)
}
export async function preferences(page: Page) {
  step("open settings")
  const opening = page.context().waitForEvent("page", { timeout: 10000 })
  await page.evaluate(id => {
    window.app.setting.open()
    window.app.setting.openTabById(id)
  }, PLUGIN_ID)
  const prefs = await opening
  expect(prefs).not.toBe(page)
  await prefs.waitForLoadState()
  const select = prefs.locator(".setting-item").filter({ has: prefs.getByText("Log data folder", { exact: true }) }).locator('select:not(.is-measuring):not([aria-hidden="true"]):visible')
  await expect(select).toBeVisible()
  return { prefs, select }
}
export async function closeSettings(page: Page, prefs: Page) {
  await page.evaluate(() => window.app.setting.close())
  await expect.poll(() => prefs.isClosed()).toBe(true)
}
export async function reopenDay(s: ObsidianSession, date: string, folder: Folder, texts: string[]) {
  step("reopen")
  await s.reopen()
  expect(await start(s)).toBe(date)
  await settings(s, folder)
  await expect(posts(await day(s.page))).toHaveText(texts)
  await disk(s, date, folder, texts)
}
