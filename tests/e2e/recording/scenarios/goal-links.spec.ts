import type { Page } from "@playwright/test"
import { PLUGIN_ID, TASK_FOLDER, openTaskChute, taskRow } from "../../helpers/aiTask"
import { expect, test } from "../fixtures"
import { createNotes } from "../helpers"

// LEV-421: projects and tasks link to a goal. A task takes its project's
// goal unless it has its own. Follows the issue's acceptance list: the
// project picks a goal, its task inherits it (the row mark and the ⚙ menu say
// so), the task picks its own, and the goal note leads back to both.

const GOALS = "Goals"
const PROJECTS = "Projects"
const taskPath = `${TASK_FOLDER}/申込ページを書く.md`

function localDateKey(): string {
  const now = new Date()
  const pad = (n: number) => String(n).padStart(2, "0")
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
}

async function frontmatterOf(page: Page, file: string): Promise<Record<string, unknown> | undefined> {
  return page.evaluate((p) => {
    const app = window.app as unknown as {
      metadataCache: { getCache(path: string): { frontmatter?: Record<string, unknown> } | null }
    }
    return app.metadataCache.getCache(p)?.frontmatter
  }, file)
}

test("goal-links", async ({ obsidian, recorder }) => {
  const { page } = obsidian
  await page.evaluate(
    ([id, goals, projects]) => {
      const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown> }
      plugin.settings.goalFeatureEnabled = true
      plugin.settings.goalsFolder = goals
      plugin.settings.projectsFolder = projects
      plugin.settings.projectBoardView = "board"
    },
    [PLUGIN_ID, GOALS, PROJECTS] as const,
  )
  const today = localDateKey()
  await createNotes(page, {
    [`${GOALS}/講座をローンチする.md`]: ["---", "status: in-progress", "---", "", "## 目的", "", "## 達成ライン", ""].join("\n"),
    [`${GOALS}/集客する.md`]: ["---", 'parent_goal: "[[講座をローンチする]]"', "status: todo", "---", ""].join("\n"),
    [`${PROJECTS}/講座サイト.md`]: ["---", "status: in-progress", "---", ""].join("\n"),
    [taskPath]: ["---", "tags:", "  - task", `target_date: "${today}"`, 'project: "[[講座サイト]]"', "---", ""].join("\n"),
    [`${TASK_FOLDER}/散歩.md`]: ["---", "tags:", "  - task", `target_date: "${today}"`, "---", ""].join("\n"),
  })
  await page.evaluate(() => {
    const workspace = window.app.workspace as unknown as { leftSplit?: { collapse?: () => void } }
    workspace.leftSplit?.collapse?.()
  })
  await openTaskChute(page)
  const view = page.locator(".taskchute-view-root")
  await view.locator(".drawer-toggle").click()
  await view.locator('.navigation-nav-item[data-section="projects"]').click()
  const card = page.locator(".project-board-card", { hasText: "講座サイト" })
  await expect(card).toBeVisible()

  await recorder.start("プロジェクトとタスクを、ゴールにつなぐ", {
    sub: "ゴール「講座をローンチする」と、その子の「集客する」がある",
    say: "プロジェクトとタスクを、ゴールにつなぎます。ゴール「講座をローンチする」と、その子の「集客する」があります。",
  })

  await recorder.chapter("① プロジェクト「講座サイト」のゴールを選ぶ", {
    sub: "プロジェクトの編集画面で「講座をローンチする」を選んで保存",
  })
  await recorder.click(card.locator(".project-board-card__instructions"))
  const dialog = page.locator(".modal.project-edit-modal")
  await expect(dialog).toBeVisible()
  const select = dialog.locator(".project-goal-select")
  await recorder.hover(select)
  await select.selectOption({ label: "講座をローンチする" })
  await recorder.pause(800)
  await recorder.click(dialog.getByRole("button", { name: "保存" }))
  await expect.poll(async () => (await frontmatterOf(page, `${PROJECTS}/講座サイト.md`))?.["goal"]).toBe(
    "[[講座をローンチする]]",
  )

  await recorder.chapter("② そのプロジェクトのタスクは、ゴールを受け継ぐ", {
    sub: "行に 🎯（薄い色）。⚙ メニューに「プロジェクトから」と出る",
  })
  await openTaskChute(page)
  const row = taskRow(page, taskPath)
  const badge = row.locator(".task-goal-badge")
  await expect(badge).toHaveClass(/is-inherited/)
  await recorder.hover(badge)
  await recorder.pause(800)
  await recorder.click(row.locator(".settings-task-button"))
  const item = page.locator(".task-settings-tooltip .task-goal-menu-item")
  await expect(item).toHaveText("🎯 ゴール: 講座をローンチする（プロジェクトから）")
  await recorder.hover(item)
  await recorder.pause(1500)

  await recorder.chapter("③ タスク自身のゴールに「集客する」を選ぶ", {
    sub: "タスクのゴールが優先される。行の 🎯 が濃くなる",
  })
  await recorder.click(item)
  const picker = page.locator(".taskchute-goal-picker")
  await expect(picker).toBeVisible()
  await recorder.pause(1200)
  await recorder.click(picker.locator(".suggestion-item", { hasText: "集客する" }))
  await expect.poll(async () => (await frontmatterOf(page, taskPath))?.["goal"]).toBe("[[集客する]]")
  await expect(badge).not.toHaveClass(/is-inherited/)
  await recorder.hover(badge)
  await recorder.pause(1500)

  await recorder.chapter("④ ゴールのノートから、つながるものにたどれる", {
    sub: "「講座をローンチする」のバックリンクに、子のゴールとプロジェクトが出る",
  })
  await page.evaluate(async (p) => {
    const app = window.app as unknown as {
      vault: { getAbstractFileByPath(path: string): unknown }
      workspace: { getLeaf(newLeaf: string): { openFile(file: unknown): Promise<void> } }
      commands: { executeCommandById(id: string): boolean }
    }
    await app.workspace.getLeaf("split").openFile(app.vault.getAbstractFileByPath(p))
    app.commands.executeCommandById("backlink:open")
  }, `${GOALS}/講座をローンチする.md`)
  const backlinks = page.locator(".workspace-leaf-content[data-type='backlink']")
  await expect(backlinks).toContainText("講座サイト")
  await expect(backlinks).toContainText("集客する")
  await recorder.pause(3000)
})
