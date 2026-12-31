import fs from "node:fs"
import path from "node:path"
import { test, expect } from "../../fixtures"

const inbox = ".taskchute/inbox/proposal-554-abcde.json"
const proposal = JSON.stringify({
  version: 1, target: { kind: "goal", name: "講座を公開する" }, tasks: [{ name: "教材を準備する" }],
})
test.use({
  language: "ja",
  seedVault: {
    ".obsidian/plugins/taskchute-plus/data.json": JSON.stringify({ goalFeatureEnabled: true, goalsFolder: "Goals" }),
    "Goals/講座を公開する.md": "---\nstatus: in-progress\n---\n\n## 目的\n\n教材を届ける\n",
    "TaskChute/Task/旧ノート.md": "# 旧ノート\n",
    "TaskChute/Tasks/新ノート.md": "# 新ノート\n",
    [inbox]: proposal,
  },
})

test("tc554-review-folder", async ({ obsidian }) => {
  const { page, vaultDir } = obsidian
  const side = process.env.TC554_SIDE
  if (side !== "before" && side !== "after") throw new Error("Missing comparison side")
  const snap = (name: string) => page.screenshot({ path: "tc554-review-folder/" + name + ".png", animations: "disabled" })
  const review = page.locator(".taskchute-proposal-review")
  await expect(review).toBeVisible()
  const undecided = () => page.evaluate(() => {
    const plugin = window.app.plugins.plugins["taskchute-plus"] as {
      pathManager: { peekGroupFolderPath(kind: "task"): string | null }
    }
    return plugin.pathManager.peekGroupFolderPath("task")
  })
  expect(await undecided()).toBeNull()
  await expect(page.locator("[data-folder-choice]")).toHaveCount(0)
  await review.hover()
  if (side === "after") {
    await snap("review")
    await page.addStyleTag({ content: ".taskchute-proposal-review:active { outline: 4px solid #eb672c !important }" })
  }
  await page.mouse.down()
  if (side === "after") await snap("press")
  await page.mouse.up()
  if (side === "before") {
    await expect(page.locator(".taskchute-proposal-import__warning")).toHaveText("案、反映記録、または宛先を読み取れません。変更はありません。")
    await expect(page.locator(".taskchute-proposal-import__discard")).toBeEnabled()
  } else {
    for (const name of ["Task", "Tasks"]) {
      const button = page.locator('[data-folder-choice="' + name + '"]')
      await expect(button).toBeVisible()
      await expect(button).toHaveText("TaskChute/" + name)
    }
    await expect(page.locator(".taskchute-proposal-import")).toHaveCount(0)
  }
  await expect(review).toBeHidden()
  await snap(side)
  expect(await undecided()).toBeNull()
  expect(fs.readFileSync(path.join(vaultDir, inbox), "utf8")).toBe(proposal)
})
