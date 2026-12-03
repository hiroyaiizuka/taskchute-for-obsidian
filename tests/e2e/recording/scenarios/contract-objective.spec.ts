import { PLUGIN_ID, TASK_FOLDER, enableAiTasks, openTaskChute, rowState, taskRow } from "../../helpers/aiTask"
import { expect, test } from "../fixtures"
import { createNotes, waitForTerminalOutput, writeSwitchableFakeClaude } from "../helpers"

// LEV-430: the recipe's "definition of done" stays as it is; the goal goes
// into the execution contract as `objective`, with a rule asking for progress
// toward its success line. Follows the issue's list: the recipe editor's
// wording, then the contract the AI receives.

const GOALS = "TaskChute/Goals"
const RECIPE_PATH = "TaskChute/Recipes/申込ページの見出し.md"
const taskPath = `${TASK_FOLDER}/申込ページの見出し.md`

function localDateKey(): string {
  const now = new Date()
  const pad = (n: number) => String(n).padStart(2, "0")
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
}

const recipe = [
  "---",
  "taskchute_recipe: true",
  "taskchute_recipe_version: 2",
  'title: "申込ページの見出し"',
  "---",
  "",
  "<!-- taskchute-recipe:goal:start -->",
  "## 完了基準",
  "",
  "見出しが 1 本書けている",
  "<!-- taskchute-recipe:goal:end -->",
  "",
  "<!-- taskchute-recipe:checklist:start -->",
  "## 手順チェックリスト",
  "",
  "- [ ] 見出しを書く <!-- taskchute-step-id: step-1 -->",
  "<!-- taskchute-recipe:checklist:end -->",
  "",
  "<!-- taskchute-recipe:quality-checklist:start -->",
  "## 品質基準チェックリスト",
  "",
  "<!-- taskchute-recipe:quality-checklist:end -->",
  "",
  "<!-- taskchute-recipe:constraints:start -->",
  "## 制約・ルール",
  "",
  "<!-- taskchute-recipe:constraints:end -->",
  "",
].join("\n")

test("contract-objective", async ({ obsidian, recorder }, testInfo) => {
  const { page } = obsidian
  const fake = writeSwitchableFakeClaude(testInfo.outputPath("bin"))
  await enableAiTasks(page, fake.file, "terminal")
  await page.evaluate(
    ([id, goals]) => {
      const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown> }
      plugin.settings.goalFeatureEnabled = true
      plugin.settings.goalsFolder = goals
      plugin.settings.recipeFeatureEnabled = true
    },
    [PLUGIN_ID, GOALS] as const,
  )
  await createNotes(page, {
    [`${GOALS}/集客する.md`]: ["---", "status: in-progress", "---", "", "## 目的", "", "講座の受講生を集める。", "", "## 達成ライン", "", "12 月 16 日までに申込が 50 人。", ""].join("\n"),
    [RECIPE_PATH]: recipe,
    [taskPath]: [
      "---",
      "tags:",
      "  - task",
      `target_date: "${localDateKey()}"`,
      'goal: "[[集客する]]"',
      `recipe: "[[${RECIPE_PATH}]]"`,
      "ai_task: true",
      "ai_task_host: claude",
      "---",
      "",
      "## Prompt",
      "",
      "申込ページの見出しを書いてください。",
      "",
    ].join("\n"),
  })
  await page.evaluate(() => {
    const workspace = window.app.workspace as unknown as { leftSplit?: { collapse?: () => void } }
    workspace.leftSplit?.collapse?.()
  })
  await openTaskChute(page)
  const row = taskRow(page, taskPath)
  await expect(row.locator(".recipe-task-badge")).toBeVisible()

  await recorder.start("レシピの「完了基準」と、ゴールの「達成ライン」を分ける", {
    sub: "このタスクには、レシピとゴール「集客する」の両方がある。AI は偽の CLI",
    say: "レシピの完了基準と、ゴールの達成ラインを分けます。このタスクには、レシピとゴールの両方があります。",
  })

  await recorder.chapter("① レシピの編集画面を開く", {
    sub: "「完了基準」の説明に、ゴールの「達成ライン」との違いが書いてある",
  })
  await recorder.click(row.locator(".settings-task-button"))
  const item = page.locator(".task-settings-tooltip .tooltip-item", { hasText: "レシピを変更" })
  await item.waitFor()
  await recorder.click(item)
  const dialog = page.locator(".modal.recipe-modal-content")
  const description = dialog.locator(".recipe-goal-group .recipe-field-description")
  await expect(description).toContainText("達成ライン")
  await recorder.hover(description)
  await recorder.pause(4000)
  await recorder.click(dialog.getByRole("button", { name: "キャンセル" }))
  await expect(dialog).toHaveCount(0)

  await recorder.chapter("② AI タスクを開始する", {
    sub: "実行契約に objective（ゴール）と、達成ラインへの進み具合を報告する決まりが入る",
  })
  await recorder.click(row.locator(".play-stop-button"))
  await expect.poll(() => rowState(row)).toBe("running")
  await waitForTerminalOutput(page, taskPath, "objective")
  await recorder.click(page.locator(".ai-run-pane__expand"))
  await expect(page.locator(".ai-pane-container--expanded")).toHaveCount(1)
  await recorder.pause(6500)
})
