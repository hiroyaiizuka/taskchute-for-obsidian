import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, TASK_FOLDER, enableAiTasks, openTaskChute, taskRow, todayKey, writeNodeCli } from "../../helpers/aiTask"
import { readJsonFile } from "../../helpers/readJsonFile"

// LEV-430: a task with a goal is asked to end its final report with how far
// the work moved toward the goal's success line — through the recipe's
// execution contract (as `objective`) when it has a recipe, through the goal
// path when it does not.

const GOALS = "Goals"
const RECIPE_PATH = "TaskChute/Recipes/Sign-up copy.md"
const TASK_PATH = `${TASK_FOLDER}/Sign-up copy.md`

function recipeDocument(): string {
  return [
    "---",
    "taskchute_recipe: true",
    "taskchute_recipe_version: 2",
    'title: "Sign-up copy"',
    "---",
    "",
    "<!-- taskchute-recipe:goal:start -->",
    "## 完了基準",
    "",
    "One headline is written",
    "<!-- taskchute-recipe:goal:end -->",
    "",
    "<!-- taskchute-recipe:checklist:start -->",
    "## 手順チェックリスト",
    "",
    "- [ ] Write the headline <!-- taskchute-step-id: step-1 -->",
    "<!-- taskchute-recipe:checklist:end -->",
    "",
    "<!-- taskchute-recipe:quality-checklist:start -->",
    "## 品質基準チェックリスト",
    "",
    "<!-- taskchute-recipe:quality-checklist:end -->",
    "",
    "<!-- taskchute-recipe:constraints:start -->",
    "## 制約・ルール",
    "",
    "- Do not create or change any file",
    "<!-- taskchute-recipe:constraints:end -->",
    "",
  ].join("\n")
}

async function setUp(page: Page, withRecipe: boolean, prompt: string): Promise<void> {
  await page.evaluate(
    ([id, goals, recipe]) => {
      const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown> }
      plugin.settings.goalFeatureEnabled = true
      plugin.settings.goalsFolder = goals
      plugin.settings.recipeFeatureEnabled = recipe
    },
    [PLUGIN_ID, GOALS, withRecipe] as const,
  )
  const notes: Array<[string, string]> = [
    [
      `${GOALS}/Get students.md`,
      ["---", "status: in-progress", "---", "", "## Purpose", "", "Fill the course.", "", "## Success line", "", "50 people sign up by December 16.", ""].join("\n"),
    ],
    [
      TASK_PATH,
      [
        "---",
        "tags:",
        "  - task",
        `target_date: "${await todayKey(page)}"`,
        'goal: "[[Get students]]"',
        ...(withRecipe ? [`recipe: "[[${RECIPE_PATH}]]"`] : []),
        "ai_task: true",
        "ai_task_host: claude",
        "---",
        "",
        "## Prompt",
        "",
        prompt,
        "",
      ].join("\n"),
    ],
    ...(withRecipe ? ([[RECIPE_PATH, recipeDocument()]] as Array<[string, string]>) : []),
  ]
  await page.evaluate(async (entries) => {
    const vault = window.app.vault as unknown as {
      getAbstractFileByPath(path: string): unknown
      createFolder(path: string): Promise<unknown>
      create(path: string, data: string): Promise<unknown>
    }
    for (const [file, content] of entries) {
      const folder = file.slice(0, file.lastIndexOf("/"))
      if (!vault.getAbstractFileByPath(folder)) await vault.createFolder(folder).catch(() => undefined)
      await vault.create(file, content)
    }
  }, notes)
  await page.waitForFunction((paths) => {
    const app = window.app as unknown as { metadataCache: { getCache(path: string): { frontmatter?: unknown } | null } }
    return paths.every((p) => !!app.metadataCache.getCache(p)?.frontmatter)
  }, notes.map(([file]) => file))
  await openTaskChute(page)
}

test("with a recipe, the contract carries the goal as its objective and asks for progress", async ({ obsidian }, testInfo) => {
  const { page } = obsidian
  const argvFile = testInfo.outputPath("argv.json")
  const cli = writeNodeCli(
    testInfo.outputPath("bin"),
    "claude-argv",
    [
      `require("node:fs").writeFileSync(${JSON.stringify(argvFile)}, JSON.stringify(process.argv.slice(2)))`,
      `console.log('{"type":"system","subtype":"init","session_id":"e2e","model":"fake"}')`,
      `setTimeout(() => { console.log('{"type":"result","subtype":"success","is_error":false,"result":"done","session_id":"e2e"}'); process.exit(0) }, 300)`,
    ].join("\n"),
  )
  await enableAiTasks(page, cli)
  await setUp(page, true, "Write the headline.")
  await taskRow(page, TASK_PATH).locator(".play-stop-button").click()
  await expect.poll(() => fs.existsSync(argvFile), { timeout: 15_000 }).toBe(true)
  const argv = await readJsonFile<string[]>(argvFile)
  const prompt = argv[argv.length - 1]
  expect(prompt).toContain("# TaskChute execution contract")
  expect(prompt).toContain("6. The objective is the goal this task serves")
  expect(prompt).toContain('"objective": {')
  expect(prompt).toContain('"successLine": "50 people sign up by December 16."')
  // The goal path does not ask twice.
  expect(prompt).not.toContain("When you finish, end your final report")
})

// The real Claude Code; run with TASKCHUTE_E2E_REAL_CLAUDE=1.
for (const withRecipe of [false, true]) {
  test(`the real Claude Code ends with progress toward the success line (${withRecipe ? "with" : "without"} a recipe)`, async ({ obsidian }) => {
    test.skip(process.env.TASKCHUTE_E2E_REAL_CLAUDE !== "1", "set TASKCHUTE_E2E_REAL_CLAUDE=1 to run against the real CLI")
    test.setTimeout(240_000)
    const { page } = obsidian
    await enableAiTasks(page, path.join(process.env.HOME ?? "", ".local", "bin", "claude"))
    await setUp(page, withRecipe, "Write one headline for the course sign-up page, as plain text in your answer. Do not create, read or change any file.")
    await taskRow(page, TASK_PATH).locator(".play-stop-button").click()
    const finalText = () =>
      page.evaluate((id) => {
        const plugin = window.app.plugins.plugins[id] as {
          aiTaskManager?: { getRuns(): Array<{ status: string; events: Array<{ kind: string; text?: string }> }> }
        }
        const run = plugin.aiTaskManager?.getRuns().find((candidate) => candidate.status === "succeeded")
        return run?.events.filter((event) => event.kind === "result").map((event) => event.text ?? "").join("\n") ?? ""
      }, PLUGIN_ID)
    await expect.poll(finalText, { timeout: 200_000, intervals: [3_000] }).not.toBe("")
    const text = await finalText()
    console.log(`[real Claude Code final report, ${withRecipe ? "with" : "without"} recipe]\n${text}`)
    expect(text).toMatch(/success line|50 (people|sign)|sign-?ups?/i)
  })
}
