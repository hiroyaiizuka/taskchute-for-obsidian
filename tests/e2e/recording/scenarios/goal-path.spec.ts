import { PLUGIN_ID, TASK_FOLDER, enableAiTasks, openTaskChute, rowState, taskRow } from "../../helpers/aiTask"
import { expect, test } from "../fixtures"
import { createNotes, waitForTerminalOutput, writeSwitchableFakeClaude } from "../helpers"

// LEV-425: an AI task linked to a goal starts with the goal path — each
// goal's purpose and success line, top-down. Follows the issue's list: the
// AI task settings name the goals, and the first prompt carries them, also
// when the goal is inherited from the project.

const GOALS = "TaskChute/Goals"
const PROJECTS = "Projects"
const taskPath = `${TASK_FOLDER}/申込ページを書く.md`

function localDateKey(): string {
  const now = new Date()
  const pad = (n: number) => String(n).padStart(2, "0")
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
}

const goalNote = (parent: string | null, purpose: string, success: string) =>
  [
    "---",
    ...(parent ? [`parent_goal: "[[${parent}]]"`] : []),
    "status: in-progress",
    "---",
    "",
    "## 目的",
    "",
    purpose,
    "",
    "## 達成ライン",
    "",
    success,
    "",
    "## メモ",
    "",
  ].join("\n")

test("goal-path", async ({ obsidian, recorder }, testInfo) => {
  const { page } = obsidian
  const fake = writeSwitchableFakeClaude(testInfo.outputPath("bin"))
  await enableAiTasks(page, fake.file, "terminal")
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
    [`${GOALS}/講座をローンチする.md`]: goalNote(null, "小さな会社の人に、TaskChute で 1 日を回す方法を教える。", "12 月 23 日に 50 人で開講する。"),
    [`${GOALS}/集客する.md`]: goalNote("講座をローンチする", "講座の受講生を集める。", "申込が 50 人を超える。"),
    [`${PROJECTS}/講座サイト.md`]: ["---", "status: in-progress", 'goal: "[[集客する]]"', "---", ""].join("\n"),
    [taskPath]: [
      "---",
      "tags:",
      "  - task",
      `target_date: "${localDateKey()}"`,
      'project: "[[講座サイト]]"',
      "ai_task: true",
      "ai_task_host: claude",
      "---",
      "",
      "## Prompt",
      "",
      "申込ページの文章を書いてください。",
      "",
    ].join("\n"),
  })
  await page.evaluate(() => {
    const workspace = window.app.workspace as unknown as { leftSplit?: { collapse?: () => void } }
    workspace.leftSplit?.collapse?.()
  })
  await openTaskChute(page)
  const row = taskRow(page, taskPath)
  await expect(row.locator(".task-goal-badge")).toHaveClass(/is-inherited/)

  await recorder.start("AI タスクに、ゴールの道筋を渡す", {
    sub: "「申込ページを書く」は、プロジェクト「講座サイト」からゴール「集客する」を受け継いでいる。AI は偽の CLI",
    say: "AI タスクに、ゴールの道筋を渡します。申込ページを書くは、プロジェクトからゴール、集客するを受け継いでいます。",
  })

  await recorder.chapter("① AI タスクの設定を開く", {
    sub: "「ゴールの道筋」は折りたたまれている。開くと、上のゴールから順にツリーで出る",
  })
  await recorder.click(row.locator(".ai-task-edit-button"))
  // Folded at first: the summary shows the path; opening it shows the rest.
  const folded = page.locator(".ai-task-goal-path")
  await expect(folded.locator(".ai-task-folded__note")).toHaveText("講座をローンチする › 集客する")
  await recorder.pause(1500)
  await recorder.click(folded.locator("summary"))
  const status = page.locator(".ai-task-goal-path-status")
  const tree = folded.locator(".ai-task-goal-path-tree")
  await expect(tree.locator(".taskchute-tree__row")).toHaveText(["🎯 講座をローンチする", "🎯 集客する"])
  await expect(status).toContainText("上のゴールから順に")
  await recorder.hover(tree)
  await recorder.pause(3500)
  await page.keyboard.press("Escape")
  await expect(status).toHaveCount(0)

  await recorder.chapter("② AI タスクを開始する", {
    sub: "最初の依頼文の先頭に、ゴールごとの目的と達成ラインが入っている",
  })
  await recorder.click(row.locator(".play-stop-button"))
  await expect.poll(() => rowState(row)).toBe("running")
  await waitForTerminalOutput(page, taskPath, "申込ページの文章")
  // The prompt is long; the expanded pane shows it from the goal path down.
  await recorder.click(page.locator(".ai-run-pane__expand"))
  await expect(page.locator(".ai-pane-container--expanded")).toHaveCount(1)
  await recorder.pause(6000)
})
