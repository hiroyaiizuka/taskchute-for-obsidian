import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, TASK_FOLDER, aiRuns, enableAiTasks, openTaskChute, rowState, taskRow, todayKey } from "../../helpers/aiTask"
import { writeCountedClaude } from "../../helpers/countedClaude"
import { createNotes } from "../../helpers/vault"

// On Windows the first start of an AI takes about three seconds to prepare. A
// task note that changed meanwhile had the list read again, and the start was
// dropped: at its time the task started one or two minutes late, and ▶ did nothing.

const AI_TASK = `${TASK_FOLDER}/Morning summary.md`
const OTHER = `${TASK_FOLDER}/Inbox review.md`

async function setUp(page: Page, cli: string, scheduled: string): Promise<void> {
  await enableAiTasks(page, cli, "terminal")
  const today = await todayKey(page)
  const head = ["---", "tags:", "  - task", `target_date: "${today}"`]
  await createNotes(page, {
    [AI_TASK]: [...head, `scheduled_time: "${scheduled}"`, "ai_task: true", "ai_task_host: claude", "---", "", "## Prompt", "", "Summarize the notes.", ""].join("\n"),
    [OTHER]: [...head, "---", ""].join("\n"),
  })
}

/** Preparing the AI takes three seconds, in which another task note changes. */
async function changeNoteWhilePreparing(page: Page): Promise<void> {
  await page.evaluate(([id, other]) => {
    const app = window.app as unknown as {
      vault: { getAbstractFileByPath(path: string): unknown }
      fileManager: { processFrontMatter(file: unknown, change: (frontmatter: Record<string, unknown>) => void): Promise<void> }
    }
    const { aiTaskManager: manager } = window.app.plugins.plugins[id] as {
      aiTaskManager: { prepareRun(...args: unknown[]): Promise<unknown> }
    }
    const prepare = manager.prepareRun.bind(manager)
    manager.prepareRun = async (...args) => {
      manager.prepareRun = prepare
      await app.fileManager.processFrontMatter(app.vault.getAbstractFileByPath(other), (frontmatter) => {
        frontmatter.scheduled_time = "10:00"
      })
      await new Promise((resolve) => window.setTimeout(resolve, 3_000))
      return prepare(...args)
    }
  }, [PLUGIN_ID, OTHER] as const)
}

const startedPaths = async (page: Page) => (await aiRuns(page)).map((run) => run.taskPath)

test.describe("Start an AI task while the list is read again", () => {
  test("a task starts at its time though another task note changes meanwhile", async ({ obsidian, home }) => {
    const { page } = obsidian
    const claude = writeCountedClaude(home!)
    await setUp(page, claude.cli, "00:00")
    await changeNoteWhilePreparing(page)

    await page.evaluate(() => void window.dispatchEvent(new Event("focus")))

    await expect.poll(() => startedPaths(page)).toEqual([AI_TASK])
    await openTaskChute(page)
    await expect.poll(() => rowState(taskRow(page, AI_TASK))).toBe("running")
    await expect.poll(() => claude.starts()).toBe(1)
  })

  test("the play button starts the task though another task note changes meanwhile", async ({ obsidian, home }) => {
    const { page } = obsidian
    const claude = writeCountedClaude(home!)
    await setUp(page, claude.cli, "23:59")
    await openTaskChute(page)
    await changeNoteWhilePreparing(page)

    await taskRow(page, AI_TASK).locator(".play-stop-button").click()

    await expect.poll(() => startedPaths(page)).toEqual([AI_TASK])
    await expect.poll(() => rowState(taskRow(page, AI_TASK))).toBe("running")
    await expect.poll(() => claude.starts()).toBe(1)
  })
})
