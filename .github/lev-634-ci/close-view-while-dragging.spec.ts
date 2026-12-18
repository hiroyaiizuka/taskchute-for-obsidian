import type { Locator, Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { TASK_FOLDER, openTaskChute, taskRow, todayKey } from "../../helpers/aiTask"
import { createNotes } from "../../helpers/vault"

const NAMES = ["Write report", "Buy stamps"]
const notePath = (name: string) => `${TASK_FOLDER}/${name}.md`
const names = (page: Page) => page.locator(".taskchute-view-root .task-item .task-name").allTextContents()

async function center(target: Locator): Promise<{ x: number; y: number }> {
  const box = await target.boundingBox()
  if (!box) throw new Error("not on screen")
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
}

test.describe("Close the view while a row is dragged", () => {
  test("closing the view mid-drag leaves no dragged row on the page", async ({ obsidian }) => {
    const { page } = obsidian
    const today = await todayKey(page)
    await createNotes(
      page,
      Object.fromEntries(
        NAMES.map((name, i) => [
          notePath(name),
          ["---", "tags:", "  - task", `target_date: "${today}"`, `scheduled_time: "09:${i}0"`, "---", ""].join("\n"),
        ]),
      ),
    )
    await openTaskChute(page)
    await expect.poll(() => names(page)).toEqual(NAMES)

    const row = taskRow(page, notePath("Buy stamps"))
    await row.hover()
    const from = await center(row.locator(".drag-handle"))
    const target = await taskRow(page, notePath("Write report")).boundingBox()
    if (!target) throw new Error("Write report is not on screen")
    await page.mouse.move(from.x, from.y)
    await page.mouse.down()
    await page.mouse.move(from.x, target.y + target.height * 0.75, { steps: 8 })
    await expect(page.locator(".task-item-drag-ghost")).toHaveCount(1)

    await page.evaluate(() => window.app.workspace.detachLeavesOfType("taskchute-view"))
    await expect(page.locator(".taskchute-view-root")).toHaveCount(0)
    await expect(page.locator(".task-item-drag-ghost")).toHaveCount(0)
    await page.mouse.up()
    await expect(page.locator(".task-item-drag-ghost")).toHaveCount(0)
  })
})
