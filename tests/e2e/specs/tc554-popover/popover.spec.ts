import fs from "node:fs"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, TASK_FOLDER, openTaskChute, rowState, taskRow, todayKey } from "../../helpers/aiTask"

// The steps of projects/record-comments-in-project-note.spec.ts:62 up to its
// first comment, then a few seconds of watching: does the comments popover of
// the task just started close by itself, what did the row look like, and is
// the text still there when it is opened again?
test.use({ isolatedHome: true, language: "ja" })

const WATCH_MS = 5000
const DRAFT = "Finish the outline before lunch"
const project = "Projects/Launch.md"
const task = TASK_FOLDER + "/Launch.md"

async function createNote(page: Page, file: string, text: string) {
  await page.evaluate(async ([target, data]) => {
    const vault = window.app.vault as unknown as {
      getAbstractFileByPath(path: string): unknown
      createFolder(path: string): Promise<unknown>
      create(path: string, data: string): Promise<unknown>
    }
    const folder = target.slice(0, target.lastIndexOf("/"))
    if (!vault.getAbstractFileByPath(folder)) await vault.createFolder(folder).catch(() => undefined)
    await vault.create(target, data)
  }, [file, text] as const)
  await page.waitForFunction((p) => {
    const app = window.app as unknown as { metadataCache: { getCache(path: string): { frontmatter?: unknown } | null } }
    return !!app.metadataCache.getCache(p)?.frontmatter
  }, file)
}

interface Change { at: number; row: string; rows: number; popover: boolean; text: number }

test("the popover of a task just started stays open", async ({ obsidian }) => {
  const { page } = obsidian
  const today = await todayKey(page)
  await page.evaluate((id) => {
    const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown> }
    plugin.settings.projectsFolder = "Projects"
  }, PLUGIN_ID)
  await createNote(page, project, "---\nstatus: in-progress\n---\n# Launch\n")
  await createNote(page, task, `---\ntags:\n  - task\ntarget_date: "${today}"\nproject: "[[Launch]]"\n---\n`)
  await openTaskChute(page)

  await page.evaluate((path) => {
    const seen: Change[] = []
    interface Change { at: number; row: string; rows: number; popover: boolean; text: number }
    ;(window as unknown as { seen: Change[] }).seen = seen
    const start = performance.now()
    const look = () => {
      const rows = document.querySelectorAll(`.task-item[data-task-path="${path}"]`)
      const row = rows[0]
      const popover = document.querySelector(".taskchute-task-comments-popover")
      const next = {
        at: Math.round(performance.now() - start),
        row: !row ? "missing" : row.classList.contains("completed") ? "done"
          : row.querySelector(".play-stop-button")?.classList.contains("stop") ? "running" : "idle",
        rows: rows.length,
        popover: !!popover,
        text: popover?.querySelector("textarea")?.value.length ?? 0,
      }
      const last = seen[seen.length - 1]
      if (!last || last.row !== next.row || last.rows !== next.rows || last.popover !== next.popover || last.text !== next.text) seen.push(next)
    }
    new MutationObserver(look).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["class"] })
    look()
  }, task)

  const row = taskRow(page, task)
  await row.locator(".play-stop-button").click()
  await expect.poll(() => rowState(row)).toBe("running")
  await row.locator(".comment-button").click()
  const popover = page.locator(".taskchute-task-comments-popover")
  const composer = popover.locator(".taskchute-day-comments-window__input textarea")
  await expect(composer).toBeFocused()
  const wrote = await composer.fill(DRAFT, { timeout: 2000 }).then(() => true, () => false)
  await page.waitForTimeout(WATCH_MS)
  const seen = await page.evaluate(() => (window as unknown as { seen: Change[] }).seen)
  const opened = seen.findIndex((change) => change.popover)
  const closed = opened >= 0 && seen.slice(opened).some((change) => !change.popover)
  let kept: boolean | null = null
  if (wrote) {
    if (await popover.count() === 0) await row.locator(".comment-button").click()
    kept = await composer.inputValue({ timeout: 5000 }) === DRAFT
  }
  fs.appendFileSync(process.env.TC_POPOVER_OUT!, JSON.stringify({ wrote, closed, kept, seen }) + "\n")
})
