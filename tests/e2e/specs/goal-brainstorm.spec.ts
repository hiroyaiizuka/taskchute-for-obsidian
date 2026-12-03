import { execFileSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../fixtures"
import { PLUGIN_ID, TASK_FOLDER, enableAiTasks, openTaskChute, writeNodeCli } from "../helpers/aiTask"
import { printed, tabOf, terminalOf } from "../recording/aiTerminal"
import { createNotes } from "../recording/helpers"

// LEV-433: "Advance with AI" and "Brainstorm with AI" in a goal's row menu
// start a Claude Code session about it, in a terminal under the goal tree. No task is made; the screen stays on the
// goals. "Create goal ▾ → Brainstorm it with AI" makes the goal, then starts
// it. Without Pro, the button opens the Pro dialog.

const GOALS = "Goals"
const GOAL = "Launch the course"
const GOAL_PATH = `${GOALS}/${GOAL}.md`
const SESSION = `Brainstorm goal - ${GOAL}`
const ADVANCE_SESSION = `Advance goal - ${GOAL}`

/** The id of the session named `name` ("Brainstorm goal - <goal>"), once it exists. */
async function sessionId(page: Page, name: string): Promise<string | null> {
  return page.evaluate(
    ([id, wanted]) => {
      const manager = (window.app.plugins.plugins[id] as {
        aiTaskManager?: { getRuns(): Array<{ id: string; taskName: string }> }
      }).aiTaskManager
      return manager?.getRuns().find((run) => run.taskName === wanted)?.id ?? null
    },
    [PLUGIN_ID, name] as const,
  )
}

function fakeClaude(testInfo: { outputPath(name: string): string }): { cli: string; argvFile: string } {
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
  return { cli, argvFile }
}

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

/** No task note, and the goal tree stays the active view with the terminal under it. */
async function expectSessionInGoalTree(page: Page, vaultDir: string): Promise<void> {
  const view = page.locator(".workspace-leaf.mod-active .goal-tree-view")
  await expect(view).toBeVisible()
  await expect(view.locator(".goal-tree-view__ai-pane.ai-pane-container--visible")).toBeVisible()
  await expect(view.locator(".ai-run-pane:not(.is-hidden)")).toBeVisible()
  await expect(view.locator(".goal-tree")).toBeVisible()
  const tasks = path.join(vaultDir, TASK_FOLDER)
  expect(fs.existsSync(tasks) ? fs.readdirSync(tasks).filter((name) => name.includes(GOAL)) : []).toEqual([])
}

test("brainstorming a new goal starts a session in the goal tree, not a task", async ({ obsidian }, testInfo) => {
  const { page, vaultDir } = obsidian
  const { cli, argvFile } = fakeClaude(testInfo)
  await enableAiTasks(page, cli, "terminal")
  await turnGoalsOn(page)
  await openGoalTree(page)
  await brainstormNewGoal(page)

  // The goal note, as "Create it yourself" makes it.
  await expect.poll(() => fs.existsSync(path.join(vaultDir, GOAL_PATH))).toBe(true)
  expect(fs.readFileSync(path.join(vaultDir, GOAL_PATH), "utf8")).toContain("## Success line")

  await expect.poll(() => sessionId(page, SESSION), { timeout: 20_000 }).not.toBeNull()
  await expectSessionInGoalTree(page, vaultDir)

  // Manual mode (every write asks); the prompt reads the context and limits what it writes.
  await expect.poll(() => fs.existsSync(argvFile), { timeout: 20_000 }).toBe(true)
  const argv = JSON.parse(fs.readFileSync(argvFile, "utf8")) as string[]
  expect(argv.slice(0, 2)).toEqual(["--permission-mode", "manual"])
  const prompt = argv[argv.length - 1]
  expect(prompt).toContain(`Goal note: ${path.join(vaultDir, GOAL_PATH)}`)
  expect(prompt).toContain(`Goals folder: ${path.join(vaultDir, GOALS)}`)
  expect(prompt).toMatch(/you may write only this goal note and new child goal notes/i)
})

test("every goal's 🤖 has \"Advance with AI\" above \"Brainstorm with AI\": advancing starts a session with the goal path", async ({ obsidian }, testInfo) => {
  const { page, vaultDir } = obsidian
  const { cli, argvFile } = fakeClaude(testInfo)
  await enableAiTasks(page, cli, "terminal")
  await turnGoalsOn(page)
  await createNotes(page, {
    [`${GOALS}/Grow the business.md`]: "---\nstatus: in-progress\n---\n\n## Success line\n\n10 sales a month\n",
    [GOAL_PATH]: '---\nstatus: in-progress\nparent_goal: "[[Grow the business]]"\n---\n\n## Success line\n\n30 sign-ups\n',
  })
  await openGoalTree(page)
  const row = page.locator(`.goal-tree__item[data-goal-path="${GOAL_PATH}"] > .goal-tree__row`)
  await expect(row).toBeVisible()
  const items = page.locator(".menu .menu-item")
  // Not in the right-click menu: AI is the row's own 🤖, apart from +.
  await row.click({ button: "right" })
  await expect(items.first()).toBeVisible()
  await expect(items.filter({ hasText: /with AI/ })).toHaveCount(0)
  await page.keyboard.press("Escape")
  await expect(items).toHaveCount(0)
  await row.hover()
  await row.locator(".goal-tree__ai").click()
  await expect(items).toHaveText(["Advance with AI", "Brainstorm with AI"])
  await items.filter({ hasText: "Advance with AI" }).click()
  await expect.poll(() => sessionId(page, ADVANCE_SESSION), { timeout: 20_000 }).not.toBeNull()
  await expectSessionInGoalTree(page, vaultDir)

  // The goal note and its goal path go in; the result goes back into the goal note.
  await expect.poll(() => fs.existsSync(argvFile), { timeout: 20_000 }).toBe(true)
  const argv = JSON.parse(fs.readFileSync(argvFile, "utf8")) as string[]
  expect(argv.slice(0, 2)).toEqual(["--permission-mode", "manual"])
  const prompt = argv[argv.length - 1]
  expect(prompt).toContain(`Move the goal "${GOAL}" one step forward`)
  expect(prompt).toContain(`Goal note: ${path.join(vaultDir, GOAL_PATH)}`)
  expect(prompt).toMatch(/# Goal path[\s\S]*## 1\. Grow the business[\s\S]*10 sales a month[\s\S]*## 2\. Launch the course[\s\S]*30 sign-ups/)
  expect(prompt).toContain('"## Progress with AI"')

  // Turning the goal feature off leaves the message, not a terminal under it.
  await page.evaluate((id) => {
    const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown> }
    plugin.settings.goalFeatureEnabled = false
    for (const leaf of window.app.workspace.getLeavesOfType("taskchute-goal-tree")) {
      ;(leaf as { view: { refresh(): void } }).view.refresh()
    }
  }, PLUGIN_ID)
  const view = page.locator(".goal-tree-view")
  await expect(view.locator(".goal-tree-view__message")).toBeVisible()
  await expect(view.locator(".ai-run-pane")).toHaveCount(0)
})

test("without Pro, the row's + \"Brainstorm it with AI\" opens the Pro dialog", async ({ obsidian }) => {
  const { page } = obsidian
  await turnGoalsOn(page)
  await createNotes(page, { [GOAL_PATH]: "---\nstatus: todo\n---\n" })
  await openGoalTree(page)
  const row = page.locator(`.goal-tree__item[data-goal-path="${GOAL_PATH}"] > .goal-tree__row`)
  await row.hover()
  await row.locator(".goal-tree__add-child").click()
  await page.locator(".menu .menu-item").filter({ hasText: "Brainstorm it with AI" }).click()
  const dialog = page.locator(".modal.taskchute-pro-upgrade-modal")
  await expect(dialog).toBeVisible()
  await expect(dialog).toContainText("Advancing or brainstorming a goal with AI needs TaskChute Plus Pro.")
  expect(await sessionId(page, SESSION)).toBeNull()
})

// With the real Claude Code: talk it through in the terminal, and what was
// agreed ends up in the goal note. Skipped where `claude` is not installed.
test("with the real Claude Code, the agreed decisions land in the goal note", async ({ obsidian }) => {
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

  await expect.poll(() => sessionId(page, SESSION), { timeout: 30_000 }).not.toBeNull()
  const runId = (await sessionId(page, SESSION))!
  await waitForFirstQuestion(page, runId)
  // Claude asks first; answer everything at once and say OK.
  const terminal = page.locator(".ai-run-pane:not(.is-hidden) .xterm").last()
  await terminal.click()
  await page.keyboard.type(
    "Purpose: sell the course to 30 people. Success line: 30 paid sign-ups. Due: 2026-12-23. " +
      "That is all decided, no child goals needed. OK - write it to the goal note now without asking more.",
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
