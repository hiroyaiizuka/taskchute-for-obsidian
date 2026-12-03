import fs from "node:fs"
import path from "node:path"
import { PLUGIN_ID, enableAiTasks, openTaskChute } from "../../helpers/aiTask"
import { printed, realClaudePath, tabOf, terminalOf } from "../aiTerminal"
import { expect, test } from "../fixtures"
import { createNotes } from "../helpers"

// LEV-433: a goal row's ＋ →「AI と壁打ちして作る」opens the create dialog
// with that goal as the parent; once made, a Claude Code session about the new
// goal opens in a terminal under the goal tree — no task, the screen stays on
// the goals. It reads the goal's context, asks one thing at a time, proposes
// child goals and makes them after an OK. Real Claude Code. "自分で作る" is
// in goal-edit, the Pro dialog in pro-upgrade.

const GOALS = "TaskChute/Goals"
const TOP = "講座をローンチする"
const CHILD = "教材を作る"
const GOAL = "集客する"
const GOAL_PATH = `${GOALS}/${GOAL}.md`
const SESSION = `ゴールを壁打ち：${GOAL}`
const NEW_CHILDREN = ["集客ページを作る", "告知を出す"]

async function sessionId(page: import("@playwright/test").Page): Promise<string | null> {
  return page.evaluate(
    ([id, wanted]) => {
      const manager = (window.app.plugins.plugins[id] as {
        aiTaskManager?: { getRuns(): Array<{ id: string; taskName: string }> }
      }).aiTaskManager
      return manager?.getRuns().find((run) => run.taskName === wanted)?.id ?? null
    },
    [PLUGIN_ID, SESSION] as const,
  )
}

test("goal-brainstorm", async ({ obsidian, recorder }) => {
  test.setTimeout(900_000)
  const { page, vaultDir } = obsidian
  await enableAiTasks(page, await realClaudePath(), "terminal")
  await page.evaluate(
    ([id, goals]) => {
      const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown> }
      plugin.settings.goalFeatureEnabled = true
      plugin.settings.goalsFolder = goals
    },
    [PLUGIN_ID, GOALS] as const,
  )
  await createNotes(page, {
    [`${GOALS}/${TOP}.md`]: ["---", "status: in-progress", "---", "", "## 目的", "", "冬の講座を出す", "", "## 達成ライン", "", ""].join("\n"),
    [`${GOALS}/${CHILD}.md`]: ["---", `parent_goal: "[[${TOP}]]"`, "status: in-progress", "---", ""].join("\n"),
  })
  await page.evaluate(() => {
    const workspace = window.app.workspace as unknown as { leftSplit?: { collapse?: () => void } }
    workspace.leftSplit?.collapse?.()
  })
  await openTaskChute(page)
  const view = page.locator(".taskchute-view-root")
  await view.locator(".drawer-toggle").click()
  await view.locator('.navigation-nav-item[data-section="goals"]').click()
  const goalView = page.locator(".goal-tree-view")
  await expect(goalView).toBeVisible()
  const row = (name: string) =>
    page.locator(`.goal-tree__item[data-goal-path="${GOALS}/${name}.md"] > .goal-tree__row`).first()
  await expect(row(CHILD)).toBeVisible()

  await recorder.start("ゴールごとに、AI と壁打ちして練る", {
    sub: "AI は本物の Claude Code。録画した人のアカウントで動いている",
    say: "ゴールごとに、AI と壁打ちして練ります。AI は本物の Claude Code です。",
  })

  await recorder.chapter("① 「講座をローンチする」の行の ＋ →「AI と壁打ちして作る」", {
    sub: "親が「講座をローンチする」に決まった状態で、ゴールを作る画面が開く",
  })
  await recorder.hover(row(TOP))
  await recorder.click(row(TOP).locator(".goal-tree__add-child"))
  await recorder.click(page.locator(".menu .menu-item").filter({ hasText: "AI と壁打ちして作る" }))
  const form = page.locator(".modal.goal-form-modal")
  await expect(form.locator(".goal-form-parent")).toHaveValue(`${GOALS}/${TOP}.md`)
  await form.locator(".goal-form-name").pressSequentially(GOAL, { delay: 60 })
  await recorder.hover(form.locator(".goal-form-parent"))
  await recorder.pause(1000)

  await recorder.chapter("② 「集客する」と入れて作ると、AI と話す画面が開く", {
    sub: "ゴールの画面のまま、下にターミナルが開く。タスクは作られない",
  })
  await recorder.click(form.getByRole("button", { name: "作る" }))
  await expect(form).toHaveCount(0)
  await expect.poll(() => sessionId(page), { timeout: 30_000 }).not.toBeNull()
  const runId = (await sessionId(page))!
  await expect(goalView.locator(".ai-run-pane:not(.is-hidden)")).toBeVisible()
  await expect(page.locator(".workspace-leaf.mod-active .goal-tree-view")).toBeVisible()

  await recorder.chapter("③ AI がゴールを読み、今との差を示して、1 つずつ質問する", {
    sub: "親・子ゴール・つながったプロジェクトとタスクを読んでから聞く",
  })
  const questionDeadline = Date.now() + 240_000
  let trusted = false
  for (;;) {
    const text = await printed(page, runId)
    if (!trusted && text.includes("trustthisfolder")) {
      trusted = true
      await tabOf(page, runId).click()
      await terminalOf(page, runId).click()
      await page.keyboard.press("Enter")
    }
    // A question ends with "？" or, as often, "ですか。" / "ますか。".
    if (/[？?]|[でま]すか。/.test(text)) break
    // Reading the context should not ask, but if a read does, it is safe to allow.
    if (/Doyouwanttoproceed/.test(text.slice(-500))) {
      await terminalOf(page, runId).click()
      await page.keyboard.press("Enter")
      await new Promise((resolve) => setTimeout(resolve, 3000))
    }
    if (Date.now() > questionDeadline) throw new Error(`Claude Code asked nothing. Printed: ${text.slice(-600)}`)
    await new Promise((resolve) => setTimeout(resolve, 1500))
  }
  if ((await printed(page, runId)).slice(-400).includes("Esctoclose")) {
    await terminalOf(page, runId).click()
    await page.keyboard.press("Escape")
  }
  await recorder.pause(4000)

  await recorder.chapter("④ 答えて、子ゴールの案に OK を出す", {
    sub: "達成ラインと、足りない子ゴールを伝える",
  })
  const terminal = goalView.locator(".ai-run-pane:not(.is-hidden) .xterm").last()
  await terminal.click()
  await page.keyboard.type(
    `達成ラインは、有料の申し込み 30 件。子ゴールは「${NEW_CHILDREN[0]}」と「${NEW_CHILDREN[1]}」の 2 つで OK。これで決まりなので、もう質問せずに子ゴールを作って、決めたことをこのゴールのノートに書いてください。`,
    { delay: 20 },
  )
  await page.keyboard.press("Enter")

  await recorder.chapter("⑤ 書く前に確認が出る。ゴールのノートなので OK する", {
    sub: "子ゴールのノートと、このゴールのノートにだけ書く",
  })
  const done = () =>
    NEW_CHILDREN.every((name) => fs.existsSync(path.join(vaultDir, GOALS, `${name}.md`))) &&
    /30/.test(fs.readFileSync(path.join(vaultDir, GOAL_PATH), "utf8"))
  const deadline = Date.now() + 480_000
  let approved = 0
  while (!done()) {
    if (Date.now() > deadline) throw new Error(`The goals were not written. Printed: ${(await printed(page, runId)).slice(-800)}`)
    const fresh = (await printed(page, runId)).slice(-700)
    if (/Doyouwantto(make|create|write|overwrite)/.test(fresh)) {
      expect(fresh).toContain(".md")
      await recorder.pause(2000)
      await terminal.click()
      await page.keyboard.press("Enter")
      approved += 1
      await new Promise((resolve) => setTimeout(resolve, 4000))
    }
    await new Promise((resolve) => setTimeout(resolve, 1500))
  }
  expect(approved).toBeGreaterThan(0)
  for (const name of NEW_CHILDREN) {
    expect(fs.readFileSync(path.join(vaultDir, GOALS, `${name}.md`), "utf8")).toContain(`parent_goal: "[[${GOAL}]]"`)
  }

  await recorder.chapter("⑥ 木に子ゴールが加わる", { sub: "「集客する」の下に 2 つ増えた" })
  const toggle = row(GOAL).locator(".goal-tree__toggle")
  await expect(toggle).toBeVisible({ timeout: 20_000 })
  if ((await toggle.getAttribute("aria-expanded")) === "false") await recorder.click(toggle)
  for (const name of NEW_CHILDREN) await expect(row(name)).toBeVisible({ timeout: 20_000 })
  await recorder.hover(row(NEW_CHILDREN[0]).locator(".goal-tree__name"))
  await recorder.pause(3000)

})
