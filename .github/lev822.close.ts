import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, enableAiTasks, openTaskChute } from "../../helpers/aiTask"
import { writeFakeAgent } from "../../helpers/fakeAgent"
import { readJsonFile } from "../../helpers/readJsonFile"

const settings = `.obsidian/plugins/${PLUGIN_ID}/data.json`
const project = "TaskChute/Projects/Course site.md"
const note = "---\nstatus: todo\n---\n"
const button = ".project-screen-frame > .taskchute-day-comments-button"
const panel = ".project-screen-frame > .taskchute-day-comments-window"

let trace:string[]=[]
const mark=(step:string)=>trace.push(Date.now()+" "+step)
test.afterEach(async ({obsidian},info)=>{
  mark("end errors="+obsidian.errors.length)
  fs.appendFileSync("evidence/probe.txt",info.title+" "+info.repeatEachIndex+"\n"+trace.join("\n")+"\n")
  trace=[]
})
function listen(page:Page) {
  page.on("pageerror",error=>mark("main error "+error.message))
  page.on("close",()=>mark("main closed"))
}
async function change(page: Page, key: "projectCommentsEnabled" | "dayCommentsEnabled", value: boolean, mode: string) {
  mark("open "+value)
  const popout = page.context().waitForEvent("page", { timeout: 3000 }).catch(() => null)
  await page.evaluate((id) => {
    window.app.setting.open()
    window.app.setting.openTabById(id)
  }, PLUGIN_ID)
  const preferences = (await popout) ?? page
  preferences.on("pageerror",error=>mark("popout error "+error.message))
  preferences.on("close",()=>mark("popout closed"))
  await preferences.waitForLoadState()
  const row = (name: string) => preferences.locator(".setting-item").filter({ has: preferences.getByText(name, { exact: true }) })
  await row("Advanced settings").click()
  const name = key === "dayCommentsEnabled" ? "Comments for the day" : "Show comments in the project list"
  const toggle = row(name).locator(".checkbox-container")
  await toggle.click()
  mark("clicked "+value)
  await expect.poll(() => page.evaluate(([id, field]) => {
    const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown> }
    return plugin.settings[field]
  }, [PLUGIN_ID, key] as const)).toBe(value)
  if (value) await expect(toggle).toHaveClass(/is-enabled/)
  else await expect(toggle).not.toHaveClass(/is-enabled/)
  if (key === "projectCommentsEnabled") await expect(page.locator(button)).toHaveJSProperty("hidden", !value)
  // Closing the popout during its redraw can raise "illegal access" even after the setting is saved.
  await toggle.evaluate(async (el) => {
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
    await Promise.all(el.getAnimations({ subtree: true }).map((animation) => animation.finished))
  })
  mark("paint "+value)
  if(mode==="escape" || mode==="focus"){
    await preferences.keyboard.press("Tab")
    mark("tab active="+await toggle.evaluate(el=>el.contains(el.ownerDocument.activeElement)))
  }
  if(mode==="held"){
    await page.bringToFront()
    if(value) {
      await page.locator(button).click()
      await expect(page.locator(panel)).toContainText("Opens on 1/31")
    } else {
      await page.locator(".project-screen__title").click()
      await expect(page.locator(button)).toBeHidden()
    }
    mark("checked with preferences open "+!preferences.isClosed())
  }
  mark("close "+value)
  if(mode==="escape") await preferences.keyboard.press("Escape")
  else await page.evaluate(() => window.app.setting.close())
  if (preferences !== page) await expect.poll(() => preferences.isClosed(),{timeout:2200}).toBe(true)
  mark("closed "+value)
}

async function openProject(page: Page) {
  await openTaskChute(page)
  const view = page.locator(".taskchute-view-root")
  await view.locator(".drawer-toggle").click()
  await view.locator('.navigation-nav-item[data-section="projects"]').click()
  await page.locator(".project-board-card", { hasText: "Course site" }).click()
  await expect(page.locator(".project-screen__title")).toHaveText("📁 Course site")
}

test.describe("an upgrade with comments in the old project folder", () => {
  const before = note + "## Log\n- [[2026-01-05]]\n    - 💬 18:10 Opens on 1/31\n"
  const oldProject = "TaskChute/Project/Course site.md"
  test.use({ seedVault: { [oldProject]: before, [settings]: '{"dayCommentsEnabled":false}' } })

  for(const mode of ["api","focus","escape","held"]) test("observe close "+mode, async ({ obsidian }) => {
    const { page, vaultDir } = obsidian
    listen(page)
    const saved = async () => (await readJsonFile<{ projectCommentsEnabled?: boolean }>(path.join(vaultDir, settings))).projectCommentsEnabled
    await expect.poll(saved).toBe(true)
    await openProject(page)
    await page.locator(button).click()
    await expect(page.locator(panel)).toContainText("Opens on 1/31")
    await change(page, "projectCommentsEnabled", false, mode)
    await expect.poll(saved).toBe(false)
    mark("reopen errors="+obsidian.errors.length)
    await obsidian.reopen()
    listen(obsidian.page)
    mark("reopened errors="+obsidian.errors.length)
    await openProject(obsidian.page)
    await expect(obsidian.page.locator(button)).toBeHidden()
    await expect.poll(saved).toBe(false)
    await change(obsidian.page, "projectCommentsEnabled", true, mode)
    if(mode!=="held") await obsidian.page.locator(button).click()
    await expect(obsidian.page.locator(panel)).toContainText("Opens on 1/31")
    expect(fs.readFileSync(path.join(vaultDir, oldProject), "utf8")).toBe(before)
  })
})
