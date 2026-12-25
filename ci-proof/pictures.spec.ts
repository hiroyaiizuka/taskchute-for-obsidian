import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { TASK_FOLDER, aiRuns, enableAiTasks, openTaskChute, rowState, taskRow, todayKey } from "../../helpers/aiTask"
import { writeFakeAgent } from "../../helpers/fakeAgent"
import { createNotes } from "../../helpers/vault"

// LEV-763, the pictures for the pull request: the same presses with the plugin
// before and after the fix. Sample data only.

const TASK = `${TASK_FOLDER}/Draft the page.md`

test.use({ language: "ja" })

async function shoot(page: Page, name: string): Promise<void> {
  await page.waitForTimeout(1_000)
  await page.locator(".ai-chat").first().screenshot({ path: path.join(process.env.PROOF!, `${name}.png`) })
}

async function startStuck(page: Page, home: string): Promise<void> {
  const agent = writeFakeAgent(home, { startsWith: path.join(home, "never") })
  await enableAiTasks(page, agent.cli)
  await createNotes(page, {
    [TASK]: ["---", "tags: [task]", `target_date: "${await todayKey(page)}"`, "ai_task: true", "ai_task_host: claude", "---", "", "## Prompt", "", "ページの下書きを書いて", ""].join("\n"),
  })
  await openTaskChute(page)
  await taskRow(page, TASK).locator(".play-stop-button").click()
  await expect(page.locator(".ai-chat__working")).toBeVisible({ timeout: 30_000 })
  const input = page.locator(".ai-chat__input")
  await input.fill("短くまとめて")
  await input.press("Enter")
  await expect(page.locator(".ai-chat__queued-text")).toHaveText("短くまとめて")
}

test("pictures", async ({ obsidian, home }) => {
  const { page } = obsidian
  await startStuck(page, home!)
  await shoot(page, "1-starting")
  await taskRow(page, TASK).locator(".play-stop-button").click()
  await expect.poll(() => rowState(taskRow(page, TASK))).toBe("done")
  await expect.poll(async () => (await aiRuns(page)).length).toBe(0)
  await shoot(page, "2-task-stopped")
})

test("the card after Stop", async ({ obsidian, home }) => {
  test.skip(!process.env.PROOF!.endsWith("after"), "There is no Stop before the fix")
  const { page } = obsidian
  await startStuck(page, home!)
  await page.locator(".ai-chat__send[aria-label='停止']").click()
  await expect(page.locator(".ai-chat__card")).toBeVisible()
  await shoot(page, "3-stopped")
})
