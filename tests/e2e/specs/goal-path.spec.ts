import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../fixtures"
import { PLUGIN_ID, TASK_FOLDER, enableAiTasks, openTaskChute, taskRow, todayKey, writeNodeCli } from "../helpers/aiTask"

// LEV-425: an AI task linked to a goal — here through its project — starts
// with the goal path: each goal's purpose and success line, top-down. The run
// log records what was sent.

const GOALS = "Goals"
const PROJECTS = "Projects"
const TASK_PATH = `${TASK_FOLDER}/Draft the sign-up page.md`

async function createNote(page: Page, file: string, lines: string[]): Promise<void> {
  await page.evaluate(
    async ([target, data]) => {
      const vault = window.app.vault as unknown as {
        getAbstractFileByPath(path: string): unknown
        createFolder(path: string): Promise<unknown>
        create(path: string, data: string): Promise<unknown>
      }
      const folder = target.slice(0, target.lastIndexOf("/"))
      if (!vault.getAbstractFileByPath(folder)) await vault.createFolder(folder).catch(() => undefined)
      await vault.create(target, data)
    },
    [file, lines.join("\n")] as const,
  )
  await page.waitForFunction((p) => {
    const app = window.app as unknown as { metadataCache: { getCache(path: string): { frontmatter?: unknown } | null } }
    return !!app.metadataCache.getCache(p)?.frontmatter
  }, file)
}

async function setUpGoalTask(page: Page, prompt: string): Promise<void> {
  await page.evaluate(
    ([id, goals, projects]) => {
      const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown> }
      plugin.settings.goalFeatureEnabled = true
      plugin.settings.goalsFolder = goals
      plugin.settings.projectsFolder = projects
    },
    [PLUGIN_ID, GOALS, PROJECTS] as const,
  )
  await createNote(page, `${GOALS}/Launch the course.md`, [
    "---",
    "status: in-progress",
    "---",
    "",
    "## Purpose",
    "",
    "Teach small-business owners to run their day with TaskChute.",
    "",
    "## Success line",
    "",
    "The course opens on December 23 with 50 students.",
    "",
  ])
  await createNote(page, `${GOALS}/Get students.md`, [
    "---",
    'parent_goal: "[[Launch the course]]"',
    "---",
    "",
    "## 目的",
    "",
    "講座の受講生を集める。",
    "",
    "## 達成ライン",
    "",
    "申込が 50 人を超える。",
    "",
  ])
  await createNote(page, `${PROJECTS}/Course site.md`, ["---", "status: in-progress", 'goal: "[[Get students]]"', "---", ""])
  await createNote(page, TASK_PATH, [
    "---",
    "tags:",
    "  - task",
    `target_date: "${await todayKey(page)}"`,
    'project: "[[Course site]]"',
    "ai_task: true",
    "ai_task_host: claude",
    "---",
    "",
    "## Prompt",
    "",
    prompt,
    "",
  ])
  await openTaskChute(page)
}

/** The run log note of the task, once written. */
function runLog(vaultDir: string): string | null {
  const root = path.join(vaultDir, "TaskChute", "AI", "Logs")
  if (!fs.existsSync(root)) return null
  for (const entry of fs.readdirSync(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith(".md")) continue
    const text = fs.readFileSync(path.join(entry.parentPath, entry.name), "utf8")
    if (text.includes(`task_path: "${TASK_PATH}"`)) return text
  }
  return null
}

test("an AI task with an inherited goal starts with the goal path, and the log records it", async ({ obsidian }, testInfo) => {
  const { page, vaultDir } = obsidian
  const argvFile = testInfo.outputPath("argv.json")
  const init = `{"type":"system","subtype":"init","session_id":"e2e","model":"fake"}`
  const result = `{"type":"result","subtype":"success","is_error":false,"result":"done","session_id":"e2e"}`
  const cli = writeNodeCli(
    testInfo.outputPath("bin"),
    "claude-argv",
    [
      `require("node:fs").writeFileSync(${JSON.stringify(argvFile)}, JSON.stringify(process.argv.slice(2)))`,
      `console.log(${JSON.stringify(init)})`,
      `setTimeout(() => { console.log(${JSON.stringify(result)}); process.exit(0) }, 300)`,
    ].join("\n"),
  )
  await enableAiTasks(page, cli)
  await setUpGoalTask(page, "Write the sign-up page copy.")

  // The settings show the path in a folded field; opening it explains it.
  await taskRow(page, TASK_PATH).locator(".ai-task-edit-button").click()
  const folded = page.locator(".ai-task-goal-path")
  await expect(folded.locator(".ai-task-folded__note")).toHaveText("Launch the course › Get students")
  await expect(folded.locator(".ai-task-goal-path-status")).toBeHidden()
  await folded.locator("summary").click()
  // Opened: the goals as a tree, top goal down, the task's own last.
  await expect(folded.locator(".taskchute-tree__row")).toHaveText(["🎯 Launch the course", "🎯 Get students"])
  await expect(folded.locator('.taskchute-tree__item[data-tree-id="1"]')).toHaveClass(/is-own-goal/)
  await expect(
    folded.locator('.taskchute-tree__item[data-tree-id="0"] > .taskchute-tree__children > .taskchute-tree__item[data-tree-id="1"]'),
  ).toHaveCount(1)
  await expect(folded.locator(".ai-task-goal-path-status")).toContainText("top goal down")
  await expect(folded).not.toContainText("secrets")
  await page.keyboard.press("Escape")

  await taskRow(page, TASK_PATH).locator(".play-stop-button").click()
  await expect.poll(() => fs.existsSync(argvFile), { timeout: 15_000 }).toBe(true)
  const argv = JSON.parse(fs.readFileSync(argvFile, "utf8")) as string[]
  const prompt = argv[argv.length - 1]
  expect(prompt.startsWith("# Goal path")).toBe(true)
  expect(prompt).toContain("## 1. Launch the course")
  expect(prompt).toContain("Purpose: Teach small-business owners to run their day with TaskChute.")
  expect(prompt).toContain("## 2. Get students")
  expect(prompt).toContain("Success line: 申込が 50 人を超える。")
  expect(prompt).toContain(`Note: ${path.join(vaultDir, GOALS, "Get students.md")}`)
  expect(prompt.indexOf("Get students")).toBeLessThan(prompt.indexOf("Write the sign-up page copy."))

  await expect.poll(() => runLog(vaultDir), { timeout: 15_000 }).toContain("prompt_goal_notes:")
  const log = runLog(vaultDir)!
  expect(log).toContain('  - "Goals/Launch the course.md"\n  - "Goals/Get students.md"')
  expect(log).toContain("prompt_context_truncated: false")
})

// Needs the real Claude Code and an account; run with TASKCHUTE_E2E_REAL_CLAUDE=1.
test("a goal chosen in the add-task dialog opens the new AI task's first prompt", async ({ obsidian }, testInfo) => {
  const { page } = obsidian
  const argvFile = testInfo.outputPath("argv.json")
  const init = `{"type":"system","subtype":"init","session_id":"e2e","model":"fake"}`
  const result = `{"type":"result","subtype":"success","is_error":false,"result":"done","session_id":"e2e"}`
  const cli = writeNodeCli(
    testInfo.outputPath("bin"),
    "claude-argv",
    [
      `require("node:fs").writeFileSync(${JSON.stringify(argvFile)}, JSON.stringify(process.argv.slice(2)))`,
      `console.log(${JSON.stringify(init)})`,
      `setTimeout(() => { console.log(${JSON.stringify(result)}); process.exit(0) }, 300)`,
    ].join("\n"),
  )
  await enableAiTasks(page, cli)
  // The goals only; the task is made in the dialog (feedback ⑦).
  await setUpGoalTask(page, "unused")
  await page.locator(".taskchute-view-root .add-task-button").click()
  const modal = page.locator(".modal-container")
  await modal.locator("input").first().fill("Write the welcome mail")
  await modal.locator('.task-type-option[data-task-type="ai"]').click()
  await modal.locator(".ai-task-prompt-input").fill("Write the welcome mail for new students.")
  await modal.locator(".ai-task-link-row--goal").click()
  const search = page.locator(".ai-task-link-search")
  await search.locator(".ai-task-link-search__input").fill("students")
  await search.locator(".ai-task-link-search__item", { hasText: "Get students" }).click()
  await expect(search).toHaveCount(0)
  await modal.locator("form").evaluate((form: HTMLFormElement) => form.requestSubmit())
  await expect(modal).toHaveCount(0)

  const created = `${TASK_FOLDER}/Write the welcome mail.md`
  await taskRow(page, created).locator(".play-stop-button").click()
  await expect.poll(() => fs.existsSync(argvFile), { timeout: 15_000 }).toBe(true)
  const argv = JSON.parse(fs.readFileSync(argvFile, "utf8")) as string[]
  const prompt = argv[argv.length - 1]
  expect(prompt.startsWith("# Goal path")).toBe(true)
  expect(prompt).toContain("## 1. Launch the course")
  expect(prompt).toContain("## 2. Get students")
  expect(prompt.indexOf("Get students")).toBeLessThan(prompt.indexOf("Write the welcome mail for new students."))
})

test("the real Claude Code can say what the goal is for, from the first prompt alone", async ({ obsidian }) => {
  test.skip(process.env.TASKCHUTE_E2E_REAL_CLAUDE !== "1", "set TASKCHUTE_E2E_REAL_CLAUDE=1 to run against the real CLI")
  test.setTimeout(180_000)
  const { page } = obsidian
  const claude = path.join(process.env.HOME ?? "", ".local", "bin", "claude")
  await enableAiTasks(page, claude)
  await setUpGoalTask(
    page,
    "Do not read or change any file. In one sentence, answer only this: what is the purpose of the top-level goal this task serves?",
  )
  await taskRow(page, TASK_PATH).locator(".play-stop-button").click()
  const answer = async () =>
    page.evaluate((id) => {
      const plugin = window.app.plugins.plugins[id] as {
        aiTaskManager?: {
          getRuns(): Array<{ status: string; events: Array<{ kind: string; text?: string }> }>
        }
      }
      const run = plugin.aiTaskManager?.getRuns().find((candidate) => candidate.status === "succeeded")
      return run?.events.filter((event) => event.kind === "assistant-text" || event.kind === "result").map((event) => event.text ?? "").join("\n") ?? ""
    }, PLUGIN_ID)
  await expect.poll(answer, { timeout: 150_000, intervals: [2_000] }).toMatch(/small[- ]business|TaskChute/i)
  logAnswer(await answer())
})

function logAnswer(text: string): void {
  console.log(`[real Claude Code answer] ${text}`)
}
