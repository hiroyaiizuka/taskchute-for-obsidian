import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, TASK_FOLDER, aiRuns, createLinkedPair, enableAiTasks, openTaskChute, readRunningTaskPaths, rowState, showBoard, taskRow, todayKey } from "../../helpers/aiTask"
import { botView, makeBot } from "../../helpers/bots"
import { reply, writeFakeAgent, type FakeStep } from "../../helpers/fakeAgent"
import { createNotes } from "../../helpers/vault"

// Looks at what no spec of the repository looks at yet. Lives on ci/verify-map only.
test.use({ isolatedHome: true })

const AI = `${TASK_FOLDER}/Morning summary.md`
const OTHER = `${TASK_FOLDER}/Inbox review.md`

async function twoTasks(page: Page): Promise<void> {
  const head = ["---", "tags:", "  - task", `target_date: "${await todayKey(page)}"`]
  await createNotes(page, {
    [AI]: [...head, 'scheduled_time: "23:59"', "ai_task: true", "ai_task_host: claude", "---", "", "## Prompt", "", "Summarize the notes.", ""].join("\n"),
    [OTHER]: [...head, "---", ""].join("\n"),
  })
}

/** The preparation is done, and hands over only `waitMs` later. */
async function slowPreparation(page: Page, waitMs: number, changed?: string): Promise<void> {
  await page.evaluate(([id, wait, other]) => {
    const app = window.app as unknown as {
      vault: { getAbstractFileByPath(path: string): unknown }
      fileManager: { processFrontMatter(file: unknown, change: (frontmatter: Record<string, unknown>) => void): Promise<void> }
    }
    const { aiTaskManager: manager } = window.app.plugins.plugins[id as string] as { aiTaskManager: { prepareRun(...args: unknown[]): Promise<unknown> } }
    const prepare = manager.prepareRun.bind(manager)
    manager.prepareRun = async (...args) => {
      manager.prepareRun = prepare
      const prepared = await prepare(...args)
      if (other) await app.fileManager.processFrontMatter(app.vault.getAbstractFileByPath(other as string), (frontmatter) => { frontmatter.scheduled_time = "10:00" })
      ;(window as unknown as { preparing: boolean }).preparing = true
      await new Promise((resolve) => window.setTimeout(resolve, wait as number))
      ;(window as unknown as { preparing: boolean }).preparing = false
      return prepared
    }
  }, [PLUGIN_ID, waitMs, changed ?? ""] as const)
}
const preparing = (page: Page) => page.evaluate(() => (window as unknown as { preparing?: boolean }).preparing)

async function linked(page: Page, home: string) {
  const agent = writeFakeAgent(home, { turns: [["until-stopped"]] })
  await enableAiTasks(page, agent.cli)
  await showBoard(page, "mixed")
  const pair = await createLinkedPair(page)
  await twoTasks(page)
  await openTaskChute(page)
  await expect(taskRow(page, pair.humanPath)).toBeVisible()
  return { agent, ...pair }
}

test("linked: both run though another note changes meanwhile", async ({ obsidian, home }, testInfo) => {
  const { page, vaultDir } = obsidian
  const { agent, humanPath, aiPath } = await linked(page, home!)
  await slowPreparation(page, 3_000, OTHER)
  await taskRow(page, humanPath).locator(".play-stop-button").click()
  await expect.poll(() => aiRuns(page), { timeout: 20_000 }).toEqual([{ taskPath: aiPath, status: "running" }])
  await expect.poll(() => rowState(taskRow(page, aiPath))).toBe("running")
  expect(await rowState(taskRow(page, humanPath))).toBe("running")
  await expect.poll(async () => (await readRunningTaskPaths(vaultDir)).sort()).toEqual([aiPath, humanPath].sort())
  await expect.poll(() => agent.messages().length).toBe(1)
  await page.screenshot({ path: testInfo.outputPath("linked.png") })
})

test("linked: the AI does not start when the human task was stopped meanwhile", async ({ obsidian, home }, testInfo) => {
  const { page } = obsidian
  const { agent, humanPath, aiPath } = await linked(page, home!)
  await slowPreparation(page, 5_000, OTHER)
  await taskRow(page, humanPath).locator(".play-stop-button").click()
  await expect.poll(() => preparing(page), { timeout: 15_000 }).toBe(true)
  await expect.poll(() => rowState(taskRow(page, humanPath))).toBe("running")
  await taskRow(page, humanPath).locator(".play-stop-button").click()
  await expect.poll(() => rowState(taskRow(page, humanPath))).toBe("done")
  expect(await preparing(page)).toBe(true)
  await expect.poll(() => preparing(page), { timeout: 15_000 }).toBe(false)
  await page.waitForTimeout(4_000)
  await page.screenshot({ path: testInfo.outputPath("stopped.png") })
  expect({ runs: await aiRuns(page), ai: await rowState(taskRow(page, aiPath)), messages: agent.messages().length }).toEqual({ runs: [], ai: "idle", messages: 0 })
})

test("a task deleted while its AI is prepared does not start", async ({ obsidian, home }, testInfo) => {
  const { page, vaultDir } = obsidian
  const agent = writeFakeAgent(home!, { turns: [["until-stopped"]] })
  await enableAiTasks(page, agent.cli)
  await twoTasks(page)
  await openTaskChute(page)
  await slowPreparation(page, 8_000)
  await taskRow(page, AI).locator(".play-stop-button").click()
  await expect.poll(() => preparing(page), { timeout: 15_000 }).toBe(true)
  await taskRow(page, AI).click({ button: "right" })
  await page.locator(".menu .menu-item", { hasText: "Delete task" }).click()
  await page.locator(".modal-container .mod-warning").click()
  await expect(taskRow(page, AI)).toHaveCount(0)
  expect(await preparing(page)).toBe(true)
  await expect.poll(() => preparing(page), { timeout: 15_000 }).toBe(false)
  await page.waitForTimeout(5_000)
  await page.screenshot({ path: testInfo.outputPath("deleted.png") })
  const seen = {
    runs: await aiRuns(page), row: await rowState(taskRow(page, AI)), messages: agent.messages().length,
    timers: await readRunningTaskPaths(vaultDir), note: fs.existsSync(path.join(vaultDir, AI)),
  }
  console.log(`SEEN deleted ${JSON.stringify(seen)}`)
  expect(seen).toEqual({ runs: [], row: "missing", messages: 0, timers: [], note: false })
})

test("artifacts: the guide has no row, and a page changed from its file keeps its title", async ({ obsidian, home }, testInfo) => {
  const { page } = obsidian
  const URL = "https://claude.ai/artifact/J2jZzqxCzNJcgB48Gm8hja"
  const tool = (toolCallId: string, input: object, text: string): FakeStep => ({
    update: { sessionUpdate: "tool_call", toolCallId, title: "Artifact", kind: "other", status: "completed", rawInput: input, content: [{ type: "content", content: { type: "text", text } }], _meta: { claudeCode: { toolName: "Artifact" } } },
  })
  const agent = writeFakeAgent(home!, {
    turns: [
      [
        tool("q", { action: "quickstart", intent: "other" }, 'Quickstart. This one result stands in for listing the Artifact types … publish with type_url: "https://claude.ai/artifact/GZLZthZ2sQjn7T16skfdeF" …'),
        tool("p1", { file_path: "/tmp/test.html", title: "Compare the prices" }, `Published /tmp/test.html at ${URL}`),
        reply("Here it is."),
      ],
      [tool("p2", { file_path: "/tmp/test.html", edits: [] }, `Published /tmp/test.html at ${URL} (Version 2)`), reply("Changed.")],
    ],
  })
  await enableAiTasks(page, agent.cli)
  await makeBot(page)
  await botView(page).getByRole("button", { name: "Talk to the bot" }).click()
  const chat = page.locator(".ai-chat")
  const say = async (text: string) => {
    await chat.locator("textarea").fill(text)
    await chat.locator("textarea").press("Enter")
  }
  await say("Compare them")
  const products = chat.locator(".ai-chat__products")
  await expect(products.locator(".ai-product")).toHaveText(["Compare the pricesArtifact"])
  await say("Change it")
  await expect(products.last().locator(".ai-product")).toHaveText(["Compare the pricesArtifact · Updated, version 2"])
  await botView(page).locator('.bot-view__tabs [data-tab="outputs"]').click()
  await expect(botView(page).locator(".bot-view__content .ai-product")).toHaveText([/^Compare the pricesArtifact · today/])
  await page.screenshot({ path: testInfo.outputPath("artifacts.png") })
})
