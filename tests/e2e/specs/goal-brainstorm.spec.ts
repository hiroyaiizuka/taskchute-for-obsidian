import { execFileSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../fixtures"
import { PLUGIN_ID, TASK_FOLDER, enableAiTasks, openTaskChute, taskRow, writeNodeCli } from "../helpers/aiTask"
import { printed, runIdOf, tabOf, terminalOf } from "../recording/aiTerminal"

// LEV-433: "Create goal ▾ → Brainstorm it with AI" makes the goal note, then
// an AI task "Refine goal - <name>" whose terminal opens under the task list.
// The AI may write only the goal note.

const GOALS = "Goals"
const GOAL = "Launch the course"
const GOAL_PATH = `${GOALS}/${GOAL}.md`
const TASK_PATH = `${TASK_FOLDER}/Refine goal - ${GOAL}.md`

/**
 * Waits until Claude Code has asked its first question, accepting the
 * fresh vault's "trust this folder" prompt on the way. Its own footer
 * ("? for shortcuts") is not a question.
 */
async function waitForFirstQuestion(page: Page, runId: string): Promise<void> {
  const deadline = Date.now() + 180_000
  let trusted = false
  for (;;) {
    const text = await printed(page, runId)
    if (!trusted && text.includes("trustthisfolder")) {
      trusted = true
      await tabOf(page, runId).click()
      await terminalOf(page, runId).click()
      await page.keyboard.press("Enter")
    }
    if (text.replace(/\?forshortcuts/g, "").split(GOAL.replace(/\s+/g, "")).slice(-1)[0].includes("?")) return
    if (Date.now() > deadline) throw new Error(`Claude Code asked nothing. Printed: ${text.slice(-600)}`)
    await new Promise((resolve) => setTimeout(resolve, 1000))
  }
}

async function turnGoalsOn(page: Page): Promise<void> {
  await page.evaluate(
    ([id, goals]) => {
      const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown> }
      plugin.settings.goalFeatureEnabled = true
      plugin.settings.goalsFolder = goals
    },
    [PLUGIN_ID, GOALS] as const,
  )
  await page.evaluate(async (folder) => {
    await (window.app.vault as unknown as { createFolder(path: string): Promise<unknown> }).createFolder(folder)
  }, GOALS)
}

async function openGoalTree(page: Page): Promise<void> {
  await openTaskChute(page)
  const view = page.locator(".taskchute-view-root")
  await view.locator(".drawer-toggle").click()
  await view.locator('.navigation-nav-item[data-section="goals"]').click()
  await expect(page.locator(".goal-tree-view")).toBeVisible()
}

/** "Create goal ▾" → "Brainstorm it with AI" → the goal's name → Create. */
async function brainstormNewGoal(page: Page): Promise<void> {
  await page.locator(".goal-tree-view__create").click()
  const items = page.locator(".menu .menu-item")
  await expect(items).toHaveText(["Create it yourself", "Brainstorm it with AI"])
  await items.filter({ hasText: "Brainstorm it with AI" }).click()
  const modal = page.locator(".modal.goal-form-modal")
  await modal.locator(".goal-form-name").fill(GOAL)
  await modal.getByRole("button", { name: "Create" }).click()
  await expect(modal).toHaveCount(0)
}

test("brainstorming a new goal starts an AI task that may write only the goal note", async ({ obsidian }, testInfo) => {
  const { page, vaultDir } = obsidian
  const argvFile = testInfo.outputPath("argv.json")
  const cli = writeNodeCli(
    testInfo.outputPath("bin"),
    "claude-argv",
    [
      `require("node:fs").writeFileSync(${JSON.stringify(argvFile)}, JSON.stringify(process.argv.slice(2)))`,
      `console.log("fake claude ready")`,
      `setInterval(() => {}, 1000)`,
    ].join("\n"),
  )
  await enableAiTasks(page, cli, "terminal")
  await turnGoalsOn(page)
  await openGoalTree(page)
  await brainstormNewGoal(page)

  // The goal note, as "Create it yourself" makes it.
  await expect.poll(() => fs.existsSync(path.join(vaultDir, GOAL_PATH))).toBe(true)
  expect(fs.readFileSync(path.join(vaultDir, GOAL_PATH), "utf8")).toContain("## Success line")

  // The task, linked to the goal, started like the play button: its terminal is open under the list.
  await expect
    .poll(() => fs.existsSync(path.join(vaultDir, TASK_PATH)) && fs.readFileSync(path.join(vaultDir, TASK_PATH), "utf8"))
    .toContain(`goal: "[[${GOAL}]]"`)
  expect(fs.readFileSync(path.join(vaultDir, TASK_PATH), "utf8")).toContain("ai_task: true")
  await expect(taskRow(page, TASK_PATH)).toBeVisible()
  await expect(page.locator(".ai-run-pane:not(.is-hidden)")).toBeVisible()

  // Manual mode (every write asks), and the prompt names the goal note as the only file to write.
  await expect.poll(() => fs.existsSync(argvFile), { timeout: 20_000 }).toBe(true)
  const argv = JSON.parse(fs.readFileSync(argvFile, "utf8")) as string[]
  const absolute = path.join(vaultDir, GOAL_PATH)
  expect(argv.slice(0, 2)).toEqual(["--permission-mode", "manual"])
  const prompt = argv[argv.length - 1]
  expect(prompt).toContain(`Goal note: ${absolute}`)
  expect(prompt).toContain("The only file you may write is the goal note above")
})

// With the real Claude Code: talk it through in the terminal, and what was
// agreed ends up in the goal note. Skipped where `claude` is not installed.
test("with the real Claude Code, the agreed purpose and success line land in the goal note", async ({ obsidian }) => {
  test.setTimeout(300_000)
  let claude = ""
  try {
    claude = execFileSync(process.platform === "win32" ? "where" : "which", ["claude"], { encoding: "utf8" })
      .split(/\r?\n/)[0]
      .trim()
  } catch {
    claude = ""
  }
  test.skip(!claude, "Claude Code is not installed")
  const { page, vaultDir } = obsidian
  await enableAiTasks(page, claude, "terminal")
  await turnGoalsOn(page)
  await openGoalTree(page)
  await brainstormNewGoal(page)

  await expect.poll(() => runIdOf(page, TASK_PATH), { timeout: 30_000 }).not.toBeNull()
  const runId = (await runIdOf(page, TASK_PATH))!
  await waitForFirstQuestion(page, runId)
  // Claude asks first; answer everything at once and say OK.
  const terminal = page.locator(".ai-run-pane:not(.is-hidden) .xterm").last()
  await terminal.click()
  await page.keyboard.type(
    "Purpose: sell the course to 30 people. Success line: 30 paid sign-ups. Due: 2026-12-23. " +
      "That is all decided, OK - write it to the goal note now without asking more.",
  )
  await page.keyboard.press("Enter")

  // Each write asks first (manual mode): approve the ones for the goal note, and nothing else.
  const goalFile = `${GOAL}.md`.replace(/\s+/g, "")
  const deadline = Date.now() + 240_000
  let approved = 0
  while (!/## Success line[\s\S]*30/.test(fs.readFileSync(path.join(vaultDir, GOAL_PATH), "utf8"))) {
    if (Date.now() > deadline) throw new Error(`The goal note was not written. Printed: ${(await printed(page, runId)).slice(-800)}`)
    const text = await printed(page, runId)
    // The replay buffer is capped, so look at its end: an open question sits there.
    const fresh = text.slice(-700)
    if (/Doyouwantto(make|create|write|overwrite)/.test(fresh)) {
      expect(fresh).toContain(goalFile)
      await terminal.click()
      await page.keyboard.press("Enter")
      approved += 1
      // Let the answered question leave the screen before looking again.
      await new Promise((resolve) => setTimeout(resolve, 4000))
    }
    await new Promise((resolve) => setTimeout(resolve, 1500))
  }
  expect(approved).toBeGreaterThan(0)
  const note = fs.readFileSync(path.join(vaultDir, GOAL_PATH), "utf8")
  expect(note).toMatch(/## Purpose[\s\S]*30/)
  expect(note).toContain("status: todo")
  // Nothing else in the vault was written by the AI.
  const touched = fs.readdirSync(path.join(vaultDir, GOALS))
  expect(touched).toEqual([`${GOAL}.md`])
})
