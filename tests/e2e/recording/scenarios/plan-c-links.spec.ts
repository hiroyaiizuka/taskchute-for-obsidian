import type { Page } from "@playwright/test"
import { PLUGIN_ID, TASK_FOLDER, enableAiTasks, openTaskChute, taskRow } from "../../helpers/aiTask"
import { expect, test } from "../fixtures"
import { createNotes, writeSwitchableFakeClaude } from "../helpers"

// Hiroya's plan C (2026-12-02) for a new AI task's goal, project and recipe,
// and LEV-396 (+ from the "AI" list opens an AI task). Recorded twice:
//
//   plan-c-links-before – the build before: + opens a human task, the goal is
//     a tree with a "selected" line, the recipe a dropdown with a notice.
//   plan-c-links        – a row each; a row opens a search right under it (in
//     the same dialog, no second modal) that shows
//     what the hovered candidate holds; the project row follows the goal.
//
// The AI CLI is the recording's fake; nothing runs on camera.

const GOALS = "Goals"
const PROJECTS = "Projects"
const TOP = "10X行動処理講座をローンチする"
const LP = "講座の LP を公開する"
const DEMO = "講座でゴール機能を見せる"
const YT = "YouTube を毎日投稿する"
const TASK = "LP の見出しを 3 案出す"

const goal = (status: string, due: string, line: string, parent?: string) =>
  [
    "---",
    ...(parent ? [`parent_goal: "[[${parent}]]"`] : []),
    `status: ${status}`,
    `due: ${due}`,
    "---",
    "",
    "## 目的",
    "",
    "受講生に TaskChute で一日を回せるようになってもらう。",
    "",
    "## 達成ライン",
    "",
    line,
    "",
  ].join("\n")

const recipe = (title: string, done: string, steps: string[]) =>
  [
    "---",
    "taskchute_recipe: true",
    "taskchute_recipe_version: 2",
    `title: "${title}"`,
    "---",
    "",
    "<!-- taskchute-recipe:goal:start -->",
    "## 完了基準",
    "",
    done,
    "<!-- taskchute-recipe:goal:end -->",
    "",
    "<!-- taskchute-recipe:checklist:start -->",
    "## 手順チェックリスト",
    "",
    ...steps.map((s, i) => `- [ ] ${s} <!-- taskchute-step-id: step-${i} -->`),
    "<!-- taskchute-recipe:checklist:end -->",
    "",
    "<!-- taskchute-recipe:quality-checklist:start -->",
    "## 品質基準チェックリスト",
    "",
    "- [ ] 申し込みボタンの文言がある <!-- taskchute-quality-check-id: quality-0 -->",
    "<!-- taskchute-recipe:quality-checklist:end -->",
    "",
    "<!-- taskchute-recipe:constraints:start -->",
    "## 制約・ルール",
    "",
    "- 1 時間以内に終える",
    "<!-- taskchute-recipe:constraints:end -->",
    "",
  ].join("\n")

async function setUp(page: Page, cli: string): Promise<void> {
  await enableAiTasks(page, cli, "terminal")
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
  await createNotes(page, {
    [`${GOALS}/${TOP}.md`]: goal("in-progress", "2026-12-23", "12/23 に講座を公開し、申し込み 100 件"),
    [`${GOALS}/${LP}.md`]: goal("in-progress", "2026-12-10", "LP を公開し、申し込みボタンが動く", TOP),
    [`${GOALS}/${DEMO}.md`]: goal("todo", "2026-12-16", "ベータ版でゴールの木とつなぎ方を見せられる", TOP),
    [`${GOALS}/${YT}.md`]: goal("in-progress", "2027-03-31", "90 日続けて毎日 1 本出す"),
    [`${PROJECTS}/LP 制作.md`]: ["---", "status: in-progress", `goal: "[[${LP}]]"`, "---", ""].join("\n"),
    [`${PROJECTS}/講座ローンチ.md`]: ["---", "status: in-progress", `goal: "[[${TOP}]]"`, "---", ""].join("\n"),
    [`${PROJECTS}/YouTube 台本.md`]: ["---", "status: todo", `goal: "[[${YT}]]"`, "---", ""].join("\n"),
    "TaskChute/Recipes/LP の文章を書く.md": recipe("LP の文章を書く", "見出し・本文・申し込みボタンの文言がそろっている", [
      "読む人を 1 人決める",
      "見出しを 3 案出す",
      "本文を書く",
      "申し込みボタンの文言を決める",
    ]),
    "TaskChute/Recipes/週の振り返り.md": recipe("週の振り返り", "できたこと・つまずき・来週の一手がある", ["予定と記録を見比べる", "来週の一手を決める"]),
  })
  await page.evaluate(() => {
    const workspace = window.app.workspace as unknown as { leftSplit?: { collapse?: () => void } }
    workspace.leftSplit?.collapse?.()
  })
  await openTaskChute(page)
}

type Recorder = {
  click: (l: ReturnType<Page["locator"]>) => Promise<void>
  hover: (l: ReturnType<Page["locator"]>) => Promise<void>
  pause: (ms: number) => Promise<void>
}

/** The task list on "AI", then +, with the task name typed. */
async function addFromAiList(page: Page, recorder: Recorder) {
  const view = page.locator(".taskchute-view-root")
  await recorder.click(view.locator('.ai-board-view-switch__segment[data-view="ai"]'))
  await recorder.click(view.locator(".add-task-button"))
  const modal = page.locator(".modal-container").filter({ has: page.locator("form") })
  await expect(modal).toBeVisible()
  await modal.locator("input").first().fill(TASK)
  return modal
}

const OPENING = {
  title: "新しい AI タスクで、ゴール・プロジェクト・レシピを選ぶ",
  sub: "ゴールは「10X行動処理講座をローンチする」とその下の 2 つ、ほかに 1 つ。AI の CLI は録画用の偽物",
}

test("plan-c-links-before", async ({ obsidian, recorder }, testInfo) => {
  const { page } = obsidian
  await setUp(page, writeSwitchableFakeClaude(testInfo.outputPath("bin")).file)
  await recorder.start(`直す前：${OPENING.title}`, { sub: OPENING.sub })

  await recorder.chapter("① 一覧を「AI」にして ＋ を押す", { sub: "人間タスクで開く。AI タスクに切り替え直す必要がある" })
  const modal = await addFromAiList(page, recorder)
  await expect(modal.locator('.task-type-option[data-task-type="human"]')).toHaveClass(/is-selected/)
  await recorder.pause(1500)
  await recorder.click(modal.locator('.task-type-option[data-task-type="ai"]'))

  await recorder.chapter("② ゴールとレシピの欄を見る", {
    sub: "ゴールは木の一覧と「選択中」の表示、レシピはプルダウンと注意書き。選び方がばらばら",
  })
  const goalField = modal.locator(".goal-tree-picker")
  await goalField.scrollIntoViewIfNeeded()
  await recorder.hover(goalField)
  await recorder.pause(2500)
  const recipeSelect = modal.locator("select.ai-task-recipe-select")
  await recipeSelect.scrollIntoViewIfNeeded()
  await recorder.hover(recipeSelect)
  await recorder.pause(2500)
})

test("plan-c-links", async ({ obsidian, recorder }, testInfo) => {
  const { page } = obsidian
  await setUp(page, writeSwitchableFakeClaude(testInfo.outputPath("bin")).file)
  await recorder.start(`直した後：${OPENING.title}`, { sub: OPENING.sub })

  await recorder.chapter("① 一覧を「AI」にして ＋ を押す", { sub: "はじめから AI タスクで開く（LEV-396）" })
  const modal = await addFromAiList(page, recorder)
  await expect(modal.locator('.task-type-option[data-task-type="ai"]')).toHaveClass(/is-selected/)
  const goalRow = modal.locator(".ai-task-link-row--goal")
  await goalRow.scrollIntoViewIfNeeded()
  await recorder.hover(goalRow)
  await recorder.pause(1500)

  await recorder.chapter("② 「🎯 ゴール」を押し、名前で探して選ぶ", {
    sub: "候補にマウスを載せると、右に達成ライン・期限・状態・道筋が出る",
  })
  await recorder.click(goalRow)
  const search = page.locator(".ai-task-link-search")
  await expect(search).toBeVisible()
  await search.locator(".ai-task-link-search__input").pressSequentially("LP", { delay: 120 })
  const lp = search.locator(".ai-task-link-search__item", { hasText: LP })
  await recorder.hover(lp)
  await expect(search.locator(".ai-task-link-search__preview")).toContainText("LP を公開し、申し込みボタンが動く")
  await recorder.pause(2500)
  await recorder.click(lp)
  await expect(goalRow.locator(".ai-task-link-row__name")).toHaveText(LP)

  await recorder.chapter("③ 「📁 プロジェクト」が出る。押すと、このゴールのプロジェクトだけが並ぶ", {
    sub: "選ばなくてもよい。選ぶと、ゴールはプロジェクトから受け継ぐ",
  })
  const projectRow = modal.locator(".ai-task-link-row--project")
  await expect(projectRow).toBeVisible()
  await recorder.click(projectRow)
  await expect(search.locator(".ai-task-link-search__item")).toHaveText(["📁 LP 制作"])
  await recorder.hover(search.locator(".ai-task-link-search__item").first())
  await recorder.pause(2000)
  await recorder.click(search.locator(".ai-task-link-search__item").first())

  await recorder.chapter("④ 「📋 レシピ」も同じ選び方", { sub: "右に完了基準・手順・品質基準が出る。注意書きと「内容を確認」はなくした" })
  const recipeRow = modal.locator(".ai-task-link-row--recipe")
  await recorder.click(recipeRow)
  const recipeItem = search.locator(".ai-task-link-search__item", { hasText: "LP の文章を書く" })
  await recorder.hover(recipeItem)
  await expect(search.locator(".ai-task-link-search__preview")).toContainText("見出し・本文・申し込みボタンの文言がそろっている")
  await recorder.pause(2500)
  await recorder.click(recipeItem)
  await recorder.pause(1500)

  await recorder.chapter("⑤ 保存する", { sub: "タスクはプロジェクト「LP 制作」に入り、ゴールはそこから受け継ぐ（🎯）" })
  await recorder.click(modal.getByRole("button", { name: "保存" }))
  await expect(modal).toHaveCount(0)
  const row = taskRow(page, `${TASK_FOLDER}/${TASK}.md`)
  await expect(row.locator(".task-goal-badge")).toBeVisible()
  await recorder.hover(row.locator(".task-goal-badge"))
  await recorder.pause(3000)
})
