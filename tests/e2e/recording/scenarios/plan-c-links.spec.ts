import type { Page } from "@playwright/test"
import { PLUGIN_ID, TASK_FOLDER, enableAiTasks, openTaskChute, taskRow } from "../../helpers/aiTask"
import { expect, test } from "../fixtures"
import { createNotes, writeSwitchableFakeClaude } from "../helpers"

// Hiroya's plan C (2026-12-02) for a new AI task's goal, project and recipe,
// and LEV-396 (+ from the "AI" list opens an AI task). Recorded twice:
//
//   plan-c-links-before – the build before: + opens a human task, the goal is
//     a tree with a "selected" line, the recipe a dropdown with a notice.
//   plan-c-links        – a row each, a search box with Obsidian's own dropdown
//     (no second modal): type to narrow or pick from the list, × empties it,
//     and what the picked one holds is folded under the row. Before: a row
//     opened a search window that showed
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

  await recorder.chapter("② 「🎯 ゴール」の欄を押すと、ゴールが下にずらっと並ぶ", {
    sub: "Obsidian の標準のドロップダウン。モーダルは重ならない。候補には上のゴールと、状態・期限が出る",
  })
  const goalInput = goalRow.locator(".ai-task-link-row__input")
  await recorder.click(goalInput)
  const dropdown = page.locator(".suggestion-container")
  await expect(dropdown.locator(".ai-task-link-suggest__item")).toHaveCount(4)
  await recorder.pause(2500)

  await recorder.chapter("③ 入力すると絞り込まれる。選ぶと、中身は下の「中身を見る」に入る", {
    sub: "「LP公開」のように、とびとびに打っても見つかる",
  })
  await goalInput.pressSequentially("LP公開", { delay: 150 })
  const lp = dropdown.locator(".ai-task-link-suggest__item", { hasText: LP })
  await expect(dropdown.locator(".ai-task-link-suggest__item")).toHaveCount(1)
  await recorder.pause(1500)
  await recorder.click(lp)
  await expect(goalInput).toHaveValue(LP)
  const goalDetails = modal.locator(".ai-task-link--goal .ai-task-link-row__details")
  await recorder.click(goalDetails.locator("summary"))
  await expect(goalDetails).toContainText("LP を公開し、申し込みボタンが動く")
  await recorder.pause(2500)

  await recorder.chapter("④ 「×」で空にして、選び直せる", { sub: "空にすると、ゴールは外れる。プロジェクトの行も消える" })
  await recorder.click(goalRow.locator(".ai-task-link-row__clear"))
  await expect(goalInput).toHaveValue("")
  await expect(modal.locator(".ai-task-link-row--project")).toBeHidden()
  await recorder.pause(1500)
  await goalInput.pressSequentially("LP", { delay: 150 })
  await recorder.click(dropdown.locator(".ai-task-link-suggest__item", { hasText: LP }))
  await expect(goalInput).toHaveValue(LP)

  await recorder.chapter("⑤ 「📁 プロジェクト」が出る。このゴールのプロジェクトだけが並ぶ", {
    sub: "選ばなくてもよい。選ぶと、ゴールはプロジェクトから受け継ぐ",
  })
  const projectInput = modal.locator(".ai-task-link-row--project .ai-task-link-row__input")
  await expect(projectInput).toBeVisible()
  await recorder.click(projectInput)
  await expect(dropdown.locator(".ai-task-link-suggest__name")).toHaveText(["📁 LP 制作"])
  await recorder.pause(1500)
  await recorder.click(dropdown.locator(".ai-task-link-suggest__item").first())

  await recorder.chapter("⑥ 「📋 レシピ」も同じ選び方", { sub: "中身を見ると、完了基準・手順・品質基準が出る" })
  const recipeInput = modal.locator(".ai-task-link-row--recipe .ai-task-link-row__input")
  await recorder.click(recipeInput)
  await recorder.pause(1000)
  await recorder.click(dropdown.locator(".ai-task-link-suggest__item", { hasText: "LP の文章を書く" }))
  const recipeDetails = modal.locator(".ai-task-link--recipe .ai-task-link-row__details")
  await recorder.click(recipeDetails.locator("summary"))
  await expect(recipeDetails).toContainText("見出し・本文・申し込みボタンの文言がそろっている")
  await recorder.pause(2500)

  await recorder.chapter("⑦ 保存する", { sub: "タスクはプロジェクト「LP 制作」に入り、ゴールはそこから受け継ぐ（🎯）" })
  await recorder.click(modal.getByRole("button", { name: "保存" }))
  await expect(modal).toHaveCount(0)
  const row = taskRow(page, `${TASK_FOLDER}/${TASK}.md`)
  await expect(row.locator(".task-goal-badge")).toBeVisible()
  await recorder.hover(row.locator(".task-goal-badge"))
  await recorder.pause(3000)
})
