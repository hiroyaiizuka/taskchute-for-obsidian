import type { Page } from "@playwright/test"
import { PLUGIN_ID, TASK_FOLDER, enableAiTasks, openTaskChute, taskRow } from "../../helpers/aiTask"
import { expect, test } from "../fixtures"
import { createNotes, writeSwitchableFakeClaude } from "../helpers"

// LEV-421 / LEV-425 feedback ⑦: a new AI task can take a goal in the
// add-task dialog, above the recipe, and its goal path then opens every run.
// Recorded twice with this file, before and after the change:
//
//   add-task-goal-before – the build before: no goal field in the dialog.
//   add-task-goal        – the change: pick a goal, and the task's settings
//                          show the goal path its runs start with.
//
// The AI CLI is the recording's fake; nothing is run on camera.

const GOALS = "Goals"
const TOP = "講座をローンチする"
const CHILD = "申し込みを 100 件にする"
const TASK = "申込お礼メールの下書き"

async function setUp(page: Page, cli: string): Promise<void> {
  await enableAiTasks(page, cli, "terminal")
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
    [`${GOALS}/${TOP}.md`]: ["---", "status: in-progress", "---", "", "## 目的", "", "受講生に TaskChute で一日を回せるようになってもらう。", ""].join("\n"),
    [`${GOALS}/${CHILD}.md`]: ["---", `parent_goal: "[[${TOP}]]"`, "status: todo", "---", "", "## 達成ライン", "", "申し込みが 100 件を超える。", ""].join("\n"),
  })
  await page.evaluate(() => {
    const workspace = window.app.workspace as unknown as { leftSplit?: { collapse?: () => void } }
    workspace.leftSplit?.collapse?.()
  })
  await openTaskChute(page)
}

type Recorder = { click: (l: ReturnType<Page["locator"]>) => Promise<void> }

async function openAiTaskDialog(page: Page, recorder: Recorder) {
  await recorder.click(page.locator(".taskchute-view-root .add-task-button"))
  const modal = page.locator(".modal-container")
  await modal.locator("input").first().fill(TASK)
  await recorder.click(modal.locator('.task-type-option[data-task-type="ai"]'))
  await expect(modal.locator(".ai-task-prompt-input")).toBeVisible()
  return modal
}

const OPENING = {
  title: "新しい AI タスクを作るときに、ゴールを選べるか",
  sub: "ゴールは「講座をローンチする」とその下の「申し込みを 100 件にする」。AI の CLI は録画用の偽物",
}

test("add-task-goal-before", async ({ obsidian, recorder }, testInfo) => {
  // The build before the change only: run with TASKCHUTE_RECORD_BUILD=before
  // against that build (see the obsidian-video-recorder skill).
  test.skip(process.env.TASKCHUTE_RECORD_BUILD !== "before", "records the build before the change")
  const { page } = obsidian
  await setUp(page, writeSwitchableFakeClaude(testInfo.outputPath("bin")).file)
  await recorder.start(`直す前：${OPENING.title}`, { sub: OPENING.sub })

  await recorder.chapter("① 「＋」から AI タスクを作り始める", {
    sub: "プロンプトとレシピの欄はあるが、ゴールを選ぶ欄がない",
  })
  const modal = await openAiTaskDialog(page, recorder)
  await expect(modal.locator(".ai-task-recipe-select")).toBeVisible()
  expect(await modal.locator(".ai-task-goal-field").count()).toBe(0)
  await recorder.pause(3000)
})

test("add-task-goal", async ({ obsidian, recorder }, testInfo) => {
  const { page } = obsidian
  await setUp(page, writeSwitchableFakeClaude(testInfo.outputPath("bin")).file)
  await recorder.start(`直した後：${OPENING.title}`, { sub: OPENING.sub })

  await recorder.chapter("① 「＋」から AI タスクを作り始める", {
    sub: "レシピの上に「ゴール（任意）」がある。最初は「ゴールなし」",
  })
  const modal = await openAiTaskDialog(page, recorder)
  const goalField = modal.locator(".ai-task-goal-field")
  await expect(goalField.locator(".goal-tree-picker__current-value")).toHaveText("ゴールなし")
  await goalField.scrollIntoViewIfNeeded()
  await recorder.pause(2000)

  await recorder.chapter("② 「申し込み」で探して、ゴールを選んで保存する", {
    sub: "いまあるゴールから選ぶ。この画面ではゴールを作らない",
  })
  await recorder.click(goalField.locator(".goal-tree-picker__search"))
  await goalField.locator(".goal-tree-picker__search").pressSequentially("申し込み", { delay: 80 })
  await recorder.click(goalField.locator(".goal-tree-picker__option", { hasText: CHILD }))
  await expect(goalField.locator(".goal-tree-picker__current-value")).toHaveText(`${TOP} › ${CHILD}`)
  await recorder.pause(1500)
  await recorder.click(modal.getByRole("button", { name: "保存" }))
  await expect(modal).toHaveCount(0)
  const row = taskRow(page, `${TASK_FOLDER}/${TASK}.md`)
  await expect(row.locator(".task-goal-badge")).toBeVisible()

  await recorder.chapter("③ 作った AI タスクの設定を開く", {
    sub: "「ゴールの道筋」に、上のゴールから順に出る。開始するたびに、これが最初の依頼文に入る",
  })
  await recorder.click(row.locator(".ai-task-edit-button"))
  const folded = page.locator(".ai-task-goal-path")
  await expect(folded.locator(".ai-task-folded__note")).toHaveText(`${TOP} › ${CHILD}`)
  await recorder.click(folded.locator("summary"))
  await expect(folded.locator(".taskchute-tree__row")).toHaveText([`🎯 ${TOP}`, `🎯 ${CHILD}`])
  await recorder.pause(3000)
})
