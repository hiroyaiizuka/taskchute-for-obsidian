import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { PLUGIN_ID, openTaskChute } from "../../helpers/aiTask"
import { expect, test } from "../fixtures"
import { createNotes } from "../helpers"

// LEV-426: in the goal tree, dragging a goal's row onto another goal moves it
// under that goal. This is the screen's way to change a parent goal; the
// command "親ゴールを変える" is shown in goal-notes (LEV-420).

const GOALS = "TaskChute/Goals"
const TOP = "講座をローンチする"
const CHILD = "教材を作る"
const MOVED = "集客する"

const goal = (status: string, parent?: string) =>
  ["---", ...(parent ? [`parent_goal: "[[${parent}]]"`] : []), `status: ${status}`, "---", ""].join("\n")

/** Grabs `name`'s row by its name and lets go over `onto`'s row, at `at` of its height. */
async function drag(page: Page, name: string, onto: string, at: number): Promise<void> {
  const tree = page.locator(".goal-tree")
  const row = (n: string) =>
    tree.locator(`.goal-tree__item[data-goal-path="${GOALS}/${n}.md"]`).first().locator(":scope > .goal-tree__row")
  const from = (await row(name).locator(".goal-tree__name").boundingBox())!
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2, { steps: 24 })
  await page.waitForTimeout(400)
  await page.mouse.down()
  const to = (await row(onto).boundingBox())!
  await page.mouse.move(to.x + to.width / 2, to.y + to.height * at, { steps: 40 })
  await page.waitForTimeout(600)
  await page.mouse.up()
}

test("goal-tree-drag", async ({ obsidian, recorder }) => {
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
    [`${GOALS}/${TOP}.md`]: goal("in-progress"),
    [`${GOALS}/${CHILD}.md`]: goal("in-progress", TOP),
    [`${GOALS}/${MOVED}.md`]: goal("todo"),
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
  await expect(tree).toBeVisible()
  const topLevel = () =>
    tree.locator(":scope > .goal-tree__item").evaluateAll((items) => items.map((item) => item.getAttribute("data-goal-path")))
  const read = (name: string) => fs.readFileSync(path.join(vaultDir, GOALS, `${name}.md`), "utf8")
  await expect.poll(topLevel).toContain(`${GOALS}/${MOVED}.md`)

  await recorder.start("親ゴールを、ゴールの木の上でドラッグして変える", {
    sub: "「集客する」が、いちばん上に置かれている。本当は「講座をローンチする」の下",
    say: "親ゴールを、ゴールの木の上でドラッグして変えます。集客するが、いちばん上に置かれています。",
  })

  await recorder.chapter("① 「集客する」を、「講座をローンチする」の行の真ん中に落とす", {
    sub: "「講座をローンチする」の下に入り、ノートの parent_goal も書きかわる",
  })
  await drag(page, MOVED, TOP, 0.5)
  await expect.poll(() => read(MOVED)).toContain(`parent_goal: "[[${TOP}]]"`)
  await expect(
    tree.locator(`.goal-tree__item[data-goal-path="${GOALS}/${TOP}.md"] .goal-tree__item[data-goal-path="${GOALS}/${MOVED}.md"]`),
  ).toBeVisible()
  await expect.poll(topLevel).not.toContain(`${GOALS}/${MOVED}.md`)
  await recorder.pause(2500)

  await recorder.chapter("② 親を、自分の子の下には動かせない", {
    sub: "「講座をローンチする」を子の「教材を作る」に落としても、何も変わらない",
  })
  await drag(page, TOP, CHILD, 0.5)
  await page.waitForTimeout(800)
  expect(read(TOP)).not.toContain("parent_goal")
  await expect.poll(topLevel).toContain(`${GOALS}/${TOP}.md`)
  await recorder.pause(2500)
})
