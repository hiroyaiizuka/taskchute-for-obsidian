import { expect, type Page } from "@playwright/test"
import { openTaskChute, PLUGIN_ID } from "../../helpers/aiTask"
import { record, step } from "./trace"

export const project = "TaskChute/Projects/Course site.md"
export const data = ".obsidian/plugins/taskchute-plus/data.json"
export const note = "---\nstatus: todo\n---\n"
export const button = ".project-screen-frame > .taskchute-day-comments-button"
export const panel = ".project-screen-frame > .taskchute-day-comments-window"
export const projectLabel = "Show the comment button on projects"
export const dayLabel = "Comments for the day"
export const rowLabel = "Show comments in the task list"

export async function openProject(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 })
  await openTaskChute(page)
  await page.locator(".taskchute-view-root .drawer-toggle").click()
  await page.locator('.navigation-nav-item[data-section="projects"]').click()
  await page.locator(".project-board-card", { hasText: "Course site" }).click()
  await expect(page.locator(".project-screen__title")).toHaveText("📁 Course site")
}
export const row = (p: Page, name: string) =>
  p.locator(".setting-item").filter({ has: p.getByText(name, { exact: true }) })
export async function preferences(page: Page, turn: string) {
  step("open:" + turn)
  const opening = page.context().waitForEvent("page", { timeout: 5000 })
  await page.evaluate(id => {
    window.app.setting.open()
    window.app.setting.openTabById(id)
  }, PLUGIN_ID)
  const prefs = await opening
  expect(prefs !== page).toBe(true)
  await prefs.waitForLoadState()
  await row(prefs, "Advanced settings").click()
  await expect(row(prefs, dayLabel)).toBeVisible()
  return prefs
}
export async function change(page: Page, key: "dayCommentsEnabled" | "projectCommentsEnabled", value: boolean,
  capture?: (p: Page) => Promise<void>) {
  const turn = key + ":" + value
  const prefs = await preferences(page, turn)
  const toggle = row(prefs, key === "dayCommentsEnabled" ? dayLabel : projectLabel).locator(".checkbox-container")
  step("toggle:" + turn)
  await toggle.click()
  await expect.poll(() => page.evaluate(([id, k]) =>
    (window.app.plugins.plugins[id] as {settings: Record<string, unknown>}).settings[k], [PLUGIN_ID,key])).toBe(value)
  if (value) await expect(toggle).toHaveClass(/is-enabled/)
  else await expect(toggle).not.toHaveClass(/is-enabled/)
  if (key === "projectCommentsEnabled" && await page.locator(button).count()) {
    await expect(page.locator(button)).toHaveJSProperty("hidden", !value)
  }
  await toggle.evaluate(async el => {
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
    await Promise.all(el.getAnimations({subtree:true}).map(a => a.finished))
  })
  if (capture) await capture(prefs)
  const close = prefs.locator('.titlebar-button.mod-close:visible,.titlebar .mod-close:visible,.titlebar [aria-label="Close window" i]:visible,.titlebar [aria-label="Close" i]:visible')
  let trusted = false
  prefs.on("console", m => { if (m.text() === "tc263:close") trusted = true })
  await close.evaluate(el => el.addEventListener("click", e => {
    if (e.isTrusted) console.info("tc263:close")
  }, { once: true, capture: true }))
  step("closing:" + turn)
  await close.click()
  await expect.poll(() => prefs.isClosed()).toBe(true)
  record("closedByUser", { trusted, key, value })
  expect.soft(trusted).toBe(true)
  step("returned:" + turn)
}
