import type { Page } from "@playwright/test"
import { PLUGIN_ID, TASK_FOLDER, openTaskChute } from "../../helpers/aiTask"
import { expect, test } from "../fixtures"
import { createNotes } from "../helpers"

// LEV-426 feedback ⑥: a goal's row shows only its name, state and due date.
// Recorded twice with this file, before and after the change:
//
//   goal-tree-rows-before – the build before: counts and time on every row.
//   goal-tree-rows        – the change: name, state and due date only.
//
// The goals are the ones from the feedback's mock. Nothing is faked.

const GOALS = "TaskChute/Goals"
const PROJECTS = "Projects"
const TOP = "10X行動処理講座を 12 月 23 日に出す"

const goal = (status: string, due: string, parent?: string) =>
  ["---", ...(parent ? [`parent_goal: "[[${parent}]]"`] : []), `status: ${status}`, `due: ${due}`, "---", ""].join("\n")

async function setUp(page: Page): Promise<void> {
  await page.evaluate(
    ([id, goals, projects]) => {
      const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown> }
      plugin.settings.goalFeatureEnabled = true
      plugin.settings.goalsFolder = goals
      plugin.settings.projectsFolder = projects
    },
    [PLUGIN_ID, GOALS, PROJECTS] as const,
  )
  await createNotes(page, {
    [`${GOALS}/${TOP}.md`]: goal("in-progress", "2026-12-23"),
    [`${GOALS}/申し込みを 100 件にする.md`]: goal("todo", "2026-12-20", TOP),
    [`${GOALS}/ローンチ動画を 3 本出す.md`]: goal("done", "2026-12-16", TOP),
    [`${GOALS}/TaskChute の売上を月 100 万にする.md`]: goal("in-progress", "2027-03-31"),
    [`${PROJECTS}/講座サイト.md`]: ["---", "status: in-progress", 'goal: "[[申し込みを 100 件にする]]"', "---", ""].join("\n"),
    [`${TASK_FOLDER}/申込フォームを作る.md`]: ["---", "tags:", "  - task", 'project: "[[講座サイト]]"', "---", ""].join("\n"),
  })
  await page.evaluate(() => {
    const workspace = window.app.workspace as unknown as { leftSplit?: { collapse?: () => void } }
    workspace.leftSplit?.collapse?.()
  })
  await openTaskChute(page)
}

async function openGoalTree(page: Page, recorder: { click: (l: ReturnType<Page["locator"]>) => Promise<void> }) {
  const view = page.locator(".taskchute-view-root")
  await recorder.click(view.locator(".drawer-toggle"))
  const goalsItem = view.locator('.navigation-nav-item[data-section="goals"]')
  await expect(goalsItem).toBeVisible()
  await recorder.click(goalsItem)
  const top = page.locator(`.goal-tree__item[data-goal-path="${GOALS}/${TOP}.md"]`).first()
  const topRow = top.locator(":scope > .goal-tree__row")
  await expect(topRow).toBeVisible()
  return topRow
}

const OPENING = {
  title: "ゴールの木の行に、何が出ているかを見る",
  sub: "ゴールはモックと同じ 4 つ。「申し込みを 100 件にする」の下にプロジェクトとタスクが 1 つずつ",
}

test("goal-tree-rows-before", async ({ obsidian, recorder }) => {
  // The build before the change only: run with TASKCHUTE_RECORD_BUILD=before
  // against that build (see the obsidian-video-recorder skill).
  test.skip(process.env.TASKCHUTE_RECORD_BUILD !== "before", "records the build before the change")
  const { page } = obsidian
  await setUp(page)
  await recorder.start(`直す前：${OPENING.title}`, { sub: OPENING.sub })

  await recorder.chapter("① メニューから「ゴール」を開く", {
    sub: "各行に、状態・期限のほか、フォルダ数・ノート数・今月の時間が並ぶ。上に「使った時間: 今月」",
  })
  const topRow = await openGoalTree(page, recorder)
  await expect(topRow).toContainText("⏱")
  await recorder.hover(topRow.locator(".goal-tree__name"))
  await recorder.pause(4000)
})

test("goal-tree-rows", async ({ obsidian, recorder }) => {
  const { page } = obsidian
  await setUp(page)
  await recorder.start(`直した後：${OPENING.title}`, { sub: OPENING.sub })

  await recorder.chapter("① メニューから「ゴール」を開く", {
    sub: "各行は、名前・状態・期限だけ。状態は未着手・進行中・完了で色が変わる",
  })
  const topRow = await openGoalTree(page, recorder)
  await expect(topRow.locator(".goal-tree__status")).toHaveText("進行中")
  await expect(topRow.locator(".goal-tree__due")).toHaveText("期限 12/23")
  await expect(topRow).not.toContainText("⏱")
  await expect(page.locator(".goal-tree-view__period")).toHaveCount(0)
  await recorder.hover(topRow.locator(".goal-tree__status"))
  await recorder.pause(4000)
})
