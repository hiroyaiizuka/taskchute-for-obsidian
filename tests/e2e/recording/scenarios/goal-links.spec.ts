import type { Page } from "@playwright/test"
import { PLUGIN_ID, TASK_FOLDER, openTaskChute, taskRow } from "../../helpers/aiTask"
import { expect, test } from "../fixtures"
import { createNotes } from "../helpers"
import { sampleGoalNotes } from "../sampleGoals"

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
    [`${GOALS}/教材を作る.md`]: ["---", 'parent_goal: "[[講座をローンチする]]"', "status: todo", "---", ""].join("\n"),
    ...sampleGoalNotes(GOALS),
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

  await recorder.chapter("① プロジェクト「講座サイト」のゴールの欄を開く", {
    sub: "ゴールはツリーで、たたんだ状態。▸ で子と孫のゴールが開く。多いときは欄の中でスクロールする",
  })
  await recorder.click(card.locator(".project-board-card__instructions"))
  const dialog = page.locator(".modal.project-edit-modal")
  await expect(dialog).toBeVisible()
  const goalField = dialog.locator(".goal-tree-picker")
  const list = goalField.locator(".goal-tree-picker__list")
  const option = (name: string) =>
    goalField.locator(".goal-tree-picker__option").filter({ has: page.locator(".goal-tree-picker__name", { hasText: name }) })
  await expect(option("集客する")).toHaveCount(0)
  const toggleOf = (name: string) =>
    goalField
      .locator(".taskchute-tree__row")
      .filter({ has: page.locator(".goal-tree-picker__name", { hasText: name }) })
      .locator(".taskchute-tree__toggle")
  await recorder.hover(list)
  await recorder.pause(800)
  await recorder.click(goalField.locator(".taskchute-tree__row").filter({ hasText: "講座をローンチする" }).locator(".taskchute-tree__toggle"))
  await expect(option("集客する")).toBeVisible()
  await expect(option("教材を作る")).toBeVisible()
  await recorder.pause(600)
  // Scroll only the list (not the dialog), so the opened branch sits at its top.
  const scrollListTo = (name: string) =>
    toggleOf(name).evaluate((el) => {
      const box = el.closest(".goal-tree-picker__list") as HTMLElement
      box.scrollTo({ top: box.scrollTop + el.getBoundingClientRect().top - box.getBoundingClientRect().top - 4, behavior: "smooth" })
    })
  await scrollListTo("副業の売上を伸ばす")
  await recorder.pause(700)
  await recorder.click(toggleOf("副業の売上を伸ばす"))
  await recorder.click(toggleOf("単価を上げる"))
  await expect(option("見積もりのひな形を見直す")).toBeVisible()
  await scrollListTo("副業の売上を伸ばす")
  await recorder.pause(1500)
  expect(await list.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true)
  await recorder.pause(800)
  await list.evaluate((el) => el.scrollTo({ top: el.scrollHeight, behavior: "smooth" }))
  await recorder.pause(1200)
  await list.evaluate((el) => el.scrollTo({ top: 0, behavior: "smooth" }))
  await recorder.pause(800)

  await recorder.chapter("② 名前で探して、選んで保存する", {
    sub: "文字を入れると、名前に含むゴールだけ。上のゴールも横に出る。消すとツリーに戻る",
  })
  const search = goalField.locator(".goal-tree-picker__search")
  await recorder.click(search)
  await search.pressSequentially("作る", { delay: 150 })
  await expect.poll(() => goalField.locator(".goal-tree-picker__option").count()).toBeGreaterThanOrEqual(2)
  await recorder.pause(2000)
  await search.fill("")
  await search.pressSequentially("集客", { delay: 150 })
  await expect(goalField.locator(".goal-tree-picker__option")).toHaveText(["講座をローンチする ›集客する"])
  await recorder.pause(1500)
  await search.press("Escape")
  await expect(search).toHaveValue("")
  await expect(dialog).toBeVisible()
  await expect(option("本を書く")).toBeVisible()
  await recorder.pause(600)
  await recorder.click(option("講座をローンチする"))
  await expect(goalField.locator(".goal-tree-picker__current-value")).toHaveText("講座をローンチする")
  await recorder.pause(800)
  await recorder.click(dialog.getByRole("button", { name: "保存" }))
  await expect.poll(async () => (await frontmatterOf(page, `${PROJECTS}/講座サイト.md`))?.["goal"]).toBe(
    "[[講座をローンチする]]",
  )

  await recorder.chapter("③ そのプロジェクトのタスクは、ゴールを受け継ぐ", {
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

  await recorder.chapter("④ タスク自身のゴールに「集客する」を選ぶ", {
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

  await recorder.chapter("⑤ ゴールのノートから、つながるものにたどれる", {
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
