import fs from "node:fs"
import path from "node:path"
import type { Locator, Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { TASK_FOLDER, openTaskChute, taskRow, todayKey } from "../../helpers/aiTask"
import { readJsonFile } from "../../helpers/readJsonFile"
import { createNotes } from "../../helpers/vault"

// LEV-634: a row being dragged when the list is drawn again, here by a day
// state synced from another device, ends that drag without dropping it.

const NAMES = ["Write report", "Call the bank", "Buy stamps"]
const notePath = (name: string) => `${TASK_FOLDER}/${name}.md`
const names = (page: Page) => page.locator(".taskchute-view-root .task-item .task-name").allTextContents()

async function center(target: Locator): Promise<{ x: number; y: number }> {
  const box = await target.boundingBox()
  if (!box) throw new Error("not on screen")
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
}

/** Presses the grip of `name` and carries it, still pressed, over the lower half of `over`. */
async function pickUp(page: Page, name: string, over: string): Promise<void> {
  const row = taskRow(page, notePath(name))
  await row.hover()
  const from = await center(row.locator(".drag-handle"))
  const target = await taskRow(page, notePath(over)).boundingBox()
  if (!target) throw new Error(`${over} is not on screen`)
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move(from.x, target.y + target.height * 0.75, { steps: 8 })
  await expect(page.locator(".task-item-drag-ghost")).toHaveCount(1)
}

test.describe("Drag a task while the list is drawn again", () => {
  test("a row let go over a slot header after a day state synced mid-drag moves nothing, and the next drag moves its row", async ({ obsidian }) => {
    const { page, vaultDir } = obsidian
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
    await page.evaluate(async () => {
      const [leaf] = window.app.workspace.getLeavesOfType("taskchute-view") as Array<{
        view: { saveTaskOrders(): Promise<void> }
      }>
      await leaf.view.saveTaskOrders()
    })
    const stateFile = path.join(vaultDir, "TaskChute", "Logs", `${today.slice(0, 7)}-state.json`)
    await expect.poll(() => fs.existsSync(stateFile)).toBe(true)

    await pickUp(page, "Buy stamps", "Write report")
    const grip = await taskRow(page, notePath("Buy stamps")).locator(".drag-handle").elementHandle()
    if (!grip) throw new Error("no grip")
    const synced = await readJsonFile(stateFile)
    fs.writeFileSync(stateFile, `${JSON.stringify(synced, null, 1)}\n`)
    await expect.poll(() => grip.evaluate((el) => el.isConnected), { timeout: 15_000 }).toBe(false)
    const header = await center(page.locator(".taskchute-view-root .time-slot-header").first())
    await page.mouse.move(header.x, header.y, { steps: 4 })
    await page.mouse.up()

    await expect(page.locator(".task-item-drag-ghost")).toHaveCount(0)
    await expect(page.locator(".taskchute-view-root .task-item.dragging")).toHaveCount(0)
    expect(await names(page)).toEqual(NAMES)

    await pickUp(page, "Buy stamps", "Write report")
    await page.mouse.up()
    await expect.poll(() => names(page)).toEqual(["Write report", "Buy stamps", "Call the bank"])
    await expect(page.locator(".task-item-drag-ghost")).toHaveCount(0)

    await page.evaluate(() => window.app.workspace.detachLeavesOfType("taskchute-view"))
    await openTaskChute(page)
    await expect.poll(() => names(page)).toEqual(["Write report", "Buy stamps", "Call the bank"])
  })
})
