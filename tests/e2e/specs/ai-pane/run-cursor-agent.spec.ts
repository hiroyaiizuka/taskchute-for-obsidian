import fs from "node:fs"
import path from "node:path"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, aiRuns, enableAiTasks, openTaskChute, taskRow } from "../../helpers/aiTask"
import { reply, writeFakeAgent } from "../../helpers/fakeAgent"

// LEV-313: Cursor is a third agent. A task made with it in the add-task
// modal is a chat with the Cursor CLI (a stand-in here), which speaks ACP itself.

test("a task made with Cursor in the add-task modal runs the Cursor CLI", async ({ obsidian, home }) => {
  const { page, vaultDir } = obsidian
  await enableAiTasks(page, writeFakeAgent(home!).cli)
  const cursor = writeFakeAgent(home!, { host: "cursor", turns: [[reply("Reviewed by fake cursor")]] })
  await page.evaluate(
    ([id, bin]) => {
      const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown> }
      plugin.settings.aiTaskCursorPath = bin
    },
    [PLUGIN_ID, cursor.cli] as const,
  )
  await openTaskChute(page)

  await page.locator(".taskchute-view-root .add-task-button").click()
  const modal = page.locator(".modal-container")
  await modal.locator("input").first().fill("Review with Cursor")
  await modal.locator('.task-type-option[data-task-type="ai"]').click()
  await modal.locator('.ai-task-agent-card[data-ai-host="cursor"]').click()
  await expect(modal.locator('.ai-task-agent-card[data-ai-host="cursor"]')).toHaveClass(/is-selected/)
  await modal.locator(".ai-task-advanced > summary").click()
  // A new task starts in auto mode; nothing to choose.
  await expect(modal.locator(".ai-task-exec-mode")).toHaveValue("auto")
  // Trusting the folder is opt-in (off by default).
  await expect(modal.locator(".ai-task-trust__checkbox")).not.toBeChecked()
  await modal.locator(".ai-task-trust__checkbox").check()
  await modal.locator(".ai-task-prompt-input").fill("Review the open pull request")
  await expect(modal.locator(".ai-task-command-preview code")).toContainText("cursor-agent")
  await modal.locator("form").evaluate((form: HTMLFormElement) => form.requestSubmit())
  await expect(modal).toHaveCount(0)

  const taskPath = "TaskChute/Tasks/Review with Cursor.md"
  const note = () => fs.readFileSync(path.join(vaultDir, taskPath), "utf8")
  await expect.poll(note).toContain("ai_task_host: cursor")
  expect(note()).toMatch(/- "?--sandbox"?\n\s*- "?disabled"?/)

  await taskRow(page, taskPath).locator(".play-stop-button").click()
  await expect(page.locator(".ai-chat__reply")).toHaveText("Reviewed by fake cursor", { timeout: 20_000 })
  expect(await aiRuns(page)).toEqual([{ taskPath, status: "running" }])
  expect(cursor.messages()).toEqual([expect.stringContaining("Review the open pull request")])
})
