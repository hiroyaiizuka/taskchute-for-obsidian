import { PLUGIN_ID, TASK_FOLDER, openTaskChute } from "../../helpers/aiTask"
import { expect, test } from "../fixtures"
import { createNotes } from "../helpers"
import { sampleGoalNotes } from "../sampleGoals"

// LEV-426: the goal tree. Follows the issue's acceptance list: Goals in the
// menu after Log, the tree from the top goal down to projects (with status)
// and today's tasks, the counts, a row opening its note, and creating a goal
// from the tree.

const GOALS = "TaskChute/Goals"
const PROJECTS = "Projects"

function localDateKey(): string {
  const now = new Date()
  const pad = (n: number) => String(n).padStart(2, "0")
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
}

const goal = (status: string, parent?: string, due?: string) =>
  ["---", ...(parent ? [`parent_goal: "[[${parent}]]"`] : []), `status: ${status}`, ...(due ? [`due: ${due}`] : []), "---", ""].join("\n")
const task = (extra: string[]) => ["---", "tags:", "  - task", ...extra, "---", ""].join("\n")

test("goal-tree", async ({ obsidian, recorder }) => {
  const { page } = obsidian
  await page.evaluate(
    ([id, goals, projects]) => {
      const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown> }
      plugin.settings.goalFeatureEnabled = true
      plugin.settings.goalsFolder = goals
      plugin.settings.projectsFolder = projects
      plugin.settings.recipeFeatureEnabled = true
    },
    [PLUGIN_ID, GOALS, PROJECTS] as const,
  )
  const today = localDateKey()
  await createNotes(page, {
    ...sampleGoalNotes(GOALS),
    [`${GOALS}/講座をローンチする.md`]: goal("in-progress", undefined, "2026-12-23"),
    [`${GOALS}/教材を作る.md`]: goal("in-progress", "講座をローンチする"),
    [`${GOALS}/集客する.md`]: goal("todo", "講座をローンチする"),
    [`${GOALS}/サポートの準備.md`]: goal("done", "講座をローンチする"),
    [`${PROJECTS}/講座サイト.md`]: ["---", "status: in-progress", 'goal: "[[集客する]]"', "---", ""].join("\n"),
    [`${PROJECTS}/広告.md`]: ["---", "status: todo", 'goal: "[[集客する]]"', "---", ""].join("\n"),
    [`${TASK_FOLDER}/申込フォームを作る.md`]: task([`target_date: "${today}"`, 'project: "[[講座サイト]]"']),
    [`${TASK_FOLDER}/告知メールを書く.md`]: task([`target_date: "${today}"`, 'goal: "[[集客する]]"']),
    [`${TASK_FOLDER}/第1回の台本.md`]: task(['goal: "[[教材を作る]]"']),
  })
  await page.evaluate(() => {
    const workspace = window.app.workspace as unknown as { leftSplit?: { collapse?: () => void } }
    workspace.leftSplit?.collapse?.()
  })
  await openTaskChute(page)
  const view = page.locator(".taskchute-view-root")

  await recorder.start("ゴールの木で、いちばん上のゴールから今日のタスクまでたどる", {
    sub: "ゴール機能はオン。「講座をローンチする」の下に、ゴール 3 つ・プロジェクト 2 つ・タスク 3 つ。ほかのゴールもある",
    say: "ゴールの木で、いちばん上のゴールから、今日のタスクまでたどります。",
  })

  await recorder.chapter("① 左上のメニューを開く", {
    sub: "ログの下に「ゴール」。並びはルーチン・レビュー・ログ・ゴール・プロジェクト・レシピ・設定",
    say: "左上のメニューを開きます。ログの下に、ゴールがあります。",
  })
  await recorder.click(view.locator(".drawer-toggle"))
  const goalsItem = view.locator('.navigation-nav-item[data-section="goals"]')
  await expect(goalsItem).toBeVisible()
  await recorder.hover(goalsItem)
  await recorder.pause(1500)

  await recorder.chapter("② 「ゴール」を押す", {
    sub: "ゴールの木が開く。行に出るのは、名前・状態・期日だけ",
    say: "ゴールを押すと、ゴールの木が開きます。行には、名前と状態と期日だけが出ます。",
  })
  await recorder.click(goalsItem)
  const top = page.locator('.goal-tree__item[data-goal-path="TaskChute/Goals/講座をローンチする.md"]').first()
  const topRow = top.locator(":scope > .goal-tree__row")
  await expect(topRow.locator(".goal-tree__status")).toBeVisible()
  await expect(topRow).not.toContainText("⏱")
  await recorder.hover(topRow.locator(".goal-tree__status"))
  await recorder.pause(2000)

  await recorder.chapter("③ 子のゴール「集客する」を開く", {
    sub: "つながるプロジェクトが状態つきで並び、今日のタスクが上に出る",
  })
  const child = top.locator('.goal-tree__item[data-goal-path="TaskChute/Goals/集客する.md"]')
  await recorder.click(child.locator(":scope > .goal-tree__row .goal-tree__toggle"))
  await expect(child.locator(".goal-tree__row--project")).toHaveCount(2)
  await expect(child.locator(".goal-tree__row--task").first()).toContainText("今日")
  await recorder.pause(3000)

  await recorder.chapter("④ 行を押すと、ノートが開く", { sub: "プロジェクト「講座サイト」のノートが開く" })
  await recorder.click(child.locator(".goal-tree__row--project", { hasText: "講座サイト" }).locator(".goal-tree__name"))
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window.app.workspace as unknown as { getActiveFile(): { path: string } | null }).getActiveFile()?.path ?? "",
      ),
    )
    .toBe(`${PROJECTS}/講座サイト.md`)
  await recorder.pause(2000)

  await recorder.chapter("⑤ 木の画面から、ゴールを作る", {
    sub: "「ゴールを作る」で「告知を出す」を「集客する」の下に作ると、木に加わる",
  })
  await page.evaluate(() => {
    const workspace = window.app.workspace as unknown as {
      getLeavesOfType(type: string): Array<{ view: unknown }>
      setActiveLeaf(leaf: unknown, options: { focus: boolean }): void
    }
    const leaf = workspace.getLeavesOfType("taskchute-goal-tree")[0]
    workspace.setActiveLeaf(leaf, { focus: true })
  })
  await recorder.click(page.locator(".goal-tree-view__create"))
  // "Create goal ▾" (LEV-433): by yourself.
  await recorder.click(page.locator(".menu .menu-item", { hasText: "自分で作る" }))
  const modal = page.locator(".modal.goal-form-modal")
  await expect(modal).toBeVisible()
  await modal.locator(".goal-form-name").pressSequentially("告知を出す", { delay: 60 })
  const parent = modal.locator(".goal-form-parent")
  await recorder.hover(parent)
  await parent.selectOption({ label: "集客する" })
  await recorder.pause(600)
  await recorder.click(modal.getByRole("button", { name: "作る" }))
  await expect(modal).toHaveCount(0)
  await expect(page.locator('.goal-tree__item[data-goal-path="TaskChute/Goals/告知を出す.md"]')).toBeVisible()
  await recorder.pause(2500)
})
