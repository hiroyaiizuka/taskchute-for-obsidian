import fs from "node:fs"
import path from "node:path"
import { PLUGIN_ID, openTaskChute } from "../../helpers/aiTask"
import { expect, test } from "../fixtures"
import { createNotes } from "../helpers"
import { sampleGoalNotes } from "../sampleGoals"

// LEV-426: on the goal tree, a goal's parent, status and due date are edited
// from its pencil or right-click, and a goal is created right under another
// from its "+". "Change parent goal" in the palette stays as a shortcut.

const GOALS = "TaskChute/Goals"

const goal = (status: string, parent?: string, due?: string) =>
  ["---", ...(parent ? [`parent_goal: "[[${parent}]]"`] : []), `status: ${status}`, ...(due ? [`due: ${due}`] : []), "---", ""].join("\n")

test("goal-edit", async ({ obsidian, recorder }) => {
  const { page, vaultDir } = obsidian
  await page.evaluate(
    ([id, goals]) => {
      const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown> }
      plugin.settings.goalFeatureEnabled = true
      plugin.settings.goalsFolder = goals
    },
    [PLUGIN_ID, GOALS] as const,
  )
  await createNotes(page, {
    ...sampleGoalNotes(GOALS),
    [`${GOALS}/講座をローンチする.md`]: goal("in-progress", undefined, "2026-12-23"),
    [`${GOALS}/集客する.md`]: goal("in-progress", "講座をローンチする"),
    [`${GOALS}/教材を作る.md`]: goal("todo", "講座をローンチする"),
    [`${GOALS}/告知を出す.md`]: goal("todo", undefined, "2026-12-10"),
  })
  await page.evaluate(() => {
    const workspace = window.app.workspace as unknown as { leftSplit?: { collapse?: () => void } }
    workspace.leftSplit?.collapse?.()
  })
  await openTaskChute(page)
  const view = page.locator(".taskchute-view-root")
  await view.locator(".drawer-toggle").click()
  await view.locator('.navigation-nav-item[data-section="goals"]').click()
  const tree = page.locator(".goal-tree")
  const item = (name: string) => tree.locator(`.goal-tree__item[data-goal-path="TaskChute/Goals/${name}.md"]`).first()
  const row = (name: string) => item(name).locator(":scope > .goal-tree__row")
  await expect(row("告知を出す")).toBeVisible()
  const read = (name: string) => fs.readFileSync(path.join(vaultDir, GOALS, `${name}.md`), "utf8")

  await recorder.start("ゴールの木の画面で、ゴールを直す・下に足す", {
    sub: "「告知を出す」は、親のないいちばん上のゴールになっている",
    say: "ゴールの木の画面で、ゴールの親、状態、期限を直し、ゴールの下に新しいゴールを足します。告知を出すは、今は親のない、いちばん上のゴールです。",
  })

  await recorder.chapter("① 「告知を出す」の行の鉛筆を押す", {
    sub: "「『告知を出す』を編集」が開く。親ゴール・状態・期限を直せる",
  })
  await recorder.hover(row("告知を出す"))
  await recorder.click(row("告知を出す").locator(".goal-tree__edit"))
  const modal = page.locator(".modal.goal-form-modal")
  await expect(modal.locator(".modal-title")).toHaveText("「告知を出す」を編集")
  await expect(modal.locator(".goal-form-due")).toHaveValue("2026-12-10")
  await recorder.pause(1500)

  await recorder.chapter("② 親に「集客する」、状態に「進行中」を選んで保存する", {
    sub: "木の「集客する」の下に移り、「進行中」になる",
  })
  const parent = modal.locator(".goal-form-parent")
  await recorder.hover(parent)
  await parent.selectOption({ label: "集客する" })
  await recorder.pause(500)
  const status = modal.locator(".goal-form-status")
  await recorder.hover(status)
  await status.selectOption("in-progress")
  await recorder.pause(500)
  await recorder.click(modal.getByRole("button", { name: "保存" }))
  await expect(modal).toHaveCount(0)
  await expect.poll(() => read("告知を出す")).toContain('parent_goal: "[[集客する]]"')
  expect(read("告知を出す")).toContain("status: in-progress")
  const students = item("集客する")
  await expect(students.locator(":scope > .goal-tree__row .goal-tree__toggle")).toHaveAttribute("aria-expanded", "false")
  await recorder.click(students.locator(":scope > .goal-tree__row .goal-tree__toggle"))
  const moved = students.locator('.goal-tree__item[data-goal-path="TaskChute/Goals/告知を出す.md"] > .goal-tree__row')
  await expect(moved).toContainText("進行中")
  await recorder.hover(moved.locator(".goal-tree__name"))
  await recorder.pause(1500)

  await recorder.chapter("③ 右クリックの「ゴールを編集」でも開ける", {
    sub: "「教材を作る」を「完了」にする。親の候補に、自分と自分の下のゴールは出ない",
  })
  await row("教材を作る").click({ button: "right", position: { x: 200, y: 12 } })
  const menuItem = page.locator(".menu .menu-item", { hasText: "ゴールを編集" })
  await expect(menuItem).toBeVisible()
  await recorder.click(menuItem)
  await expect(modal.locator(".modal-title")).toHaveText("「教材を作る」を編集")
  await expect(modal.locator(".goal-form-parent option", { hasText: "教材を作る" })).toHaveCount(0)
  await recorder.hover(modal.locator(".goal-form-status"))
  await modal.locator(".goal-form-status").selectOption("done")
  await recorder.pause(500)
  await recorder.click(modal.getByRole("button", { name: "保存" }))
  await expect(modal).toHaveCount(0)
  await expect.poll(() => read("教材を作る")).toContain("status: done")
  await expect(row("教材を作る")).toContainText("完了")
  await recorder.hover(row("教材を作る").locator(".goal-tree__status"))
  await recorder.pause(1500)

  await recorder.chapter("④ 「集客する」の行の ＋ →「自分で作る」で、その下にゴールを作る", {
    sub: "親に「集客する」が選ばれた状態で開く。名前を入れて作ると、木の「集客する」の下に加わる",
  })
  await recorder.hover(row("集客する"))
  await recorder.click(row("集客する").locator(".goal-tree__add-child"))
  await recorder.click(page.locator(".menu .menu-item").filter({ hasText: "自分で作る" }))
  await expect(modal.locator(".modal-title")).toHaveText("ゴールを作る")
  await expect(modal.locator(".goal-form-parent")).toHaveValue("TaskChute/Goals/集客する.md")
  await modal.locator(".goal-form-name").pressSequentially("広告を出す", { delay: 60 })
  await recorder.hover(modal.locator(".goal-form-parent"))
  await recorder.pause(1000)
  await recorder.click(modal.getByRole("button", { name: "作る" }))
  await expect(modal).toHaveCount(0)
  await expect.poll(() => fs.existsSync(path.join(vaultDir, GOALS, "広告を出す.md")) && read("広告を出す")).toContain('parent_goal: "[[集客する]]"')
  const added = students.locator('.goal-tree__item[data-goal-path="TaskChute/Goals/広告を出す.md"] > .goal-tree__row')
  await expect(added).toBeVisible()
  await recorder.hover(added.locator(".goal-tree__name"))
  await recorder.pause(2000)

  await recorder.chapter("⑤ 行をドラッグして、並べかえる・ほかのゴールの下へ動かす", {
    sub: "行の上下の端に落とすとその前後へ。真ん中に落とすと、そのゴールの下に入る",
  })
  const drag = async (name: string, onto: string, at: number) => {
    await recorder.hover(row(name).locator(".goal-tree__name"))
    const to = (await row(onto).boundingBox())!
    await page.mouse.down()
    await page.mouse.move(to.x + to.width / 3, to.y + to.height * at, { steps: 30 })
    await recorder.pause(900)
    await page.mouse.up()
  }
  // 「広告を出す」を「告知を出す」の上へ。
  await drag("広告を出す", "告知を出す", 0.1)
  await expect.poll(() => read("広告を出す")).toContain("order: 1")
  await expect
    .poll(() =>
      students
        .locator(":scope > .taskchute-tree__children > .goal-tree__item")
        .evaluateAll((items) => items.map((item) => item.getAttribute("data-goal-path"))),
    )
    .toEqual(["TaskChute/Goals/広告を出す.md", "TaskChute/Goals/告知を出す.md"])
  await recorder.pause(1200)
  // 「チームの採用を進める」を「副業の売上を伸ばす」の真ん中へ。
  await drag("チームの採用を進める", "副業の売上を伸ばす", 0.5)
  await expect.poll(() => read("チームの採用を進める")).toContain('parent_goal: "[[副業の売上を伸ばす]]"')
  await expect(
    item("副業の売上を伸ばす").locator('.goal-tree__item[data-goal-path="TaskChute/Goals/チームの採用を進める.md"]'),
  ).toBeVisible()
  await recorder.pause(2000)
})
