import { execFileSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import type { Locator, Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, TASK_FOLDER, enableAiTasks, openTaskChute, writeNodeCli } from "../../helpers/aiTask"
import { closeMenu } from "../../helpers/menu"
import { readJsonFile } from "../../helpers/readJsonFile"
import { printed } from "../../helpers/aiTerminal"
import { createNotes } from "../../helpers/vault"

// LEV-433, plan C: "AI ▾ → Advance with AI / Brainstorm with AI" on a goal's
// row starts a Claude Code session about it, in a terminal under the goal
// tree. The screen stays on the goals; the session is a task of the day under
// its own name (LEV-607). Without Pro, the items open the Pro dialog.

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
 * The session's pane under the goal tree. A TaskChute view left open in
 * another tab has its own AI pane that lists the same run, hidden; a bare
 * `[data-run-id]` locator finds both.
 */
function goalPane(page: Page): Locator {
  return page.locator(".goal-tree-view .goal-tree-view__ai-pane")
}

/**
 * Manual mode asks before every command, also the ones that only look
 * around the vault (find, cat, grep). Approves an open one: the first
 * choice is "Yes". What the AI may write is checked on the vault itself.
 */
async function approveCommand(page: Page, runId: string, tail: string): Promise<boolean> {
  if (!tail.includes("Doyouwanttoproceed?")) return false
  await goalPane(page).locator(`.ai-run-pane__body[data-run-id="${runId}"] .xterm`).click()
  await page.keyboard.press("Enter")
  await new Promise((resolve) => setTimeout(resolve, 3000))
  return true
}

/**
 * Waits until Claude Code has asked its first question, accepting the
 * fresh vault's "trust this folder" prompt on the way. Its own footer
 * ("? for shortcuts") is not a question. A question written as a list of
 * choices may end without "?": then Claude Code waiting at its input
 * (the footer or a list to pick from, and nothing printed for a while)
 * counts as asked.
 */
async function waitForFirstQuestion(page: Page, runId: string): Promise<void> {
  const deadline = Date.now() + 180_000
  let trusted = false
  let last = ""
  let quietSince = Date.now()
  for (;;) {
    const text = await printed(page, runId)
    const tail = text.slice(-300)
    if (tail !== last) {
      last = tail
      quietSince = Date.now()
    }
    if (!trusted && text.includes("trustthisfolder")) {
      trusted = true
      const pane = goalPane(page)
      await pane.locator(`.ai-run-pane__tab[data-run-id="${runId}"]`).click()
      await pane.locator(`.ai-run-pane__body[data-run-id="${runId}"] .xterm`).click()
      // The cursor starts on the first choice. Some versions list "No, exit"
      // first, where Enter alone quits Claude Code: move down to "Yes" then.
      const yes = text.lastIndexOf("Yes,")
      const no = text.lastIndexOf("No,exit")
      if (no >= 0 && no < yes) await page.keyboard.press("ArrowDown")
      await page.keyboard.press("Enter")
    }
    if (await approveCommand(page, runId, tail)) continue
    if (text.replace(/\?forshortcuts/g, "").split(GOAL.replace(/\s+/g, "")).slice(-1)[0].includes("?")) return
    const waiting = tail.includes("?forshortcuts") || tail.includes("Entertoselect")
    if (waiting && Date.now() - quietSince > 8_000) return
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
  await view.locator('.navigation-nav-item[data-section="tree"]').click()
  await expect(page.locator(".goal-tree-view")).toBeVisible()
}

/** The goal's row "AI ▾" → `label`. */
async function pickFromAi(page: Page, label: string): Promise<void> {
  const row = page.locator(`.goal-tree__item[data-goal-path="${GOAL_PATH}"] > .goal-tree__row`)
  await row.hover()
  await row.locator(".goal-tree__ai").click()
  const panel = page.locator(".ai-launch-picker")
  await expect(panel).toHaveCount(1)
  await expect(panel.locator('[data-mode="advance"]')).toHaveAttribute("aria-pressed", "true")
  if (label === "Brainstorm with AI") await panel.locator('[data-mode="brainstorm"]').click()
  await panel.locator('[data-ai-start="claude"]').click()
}

/** The goal tree stays the active view with the terminal under it; the one task note is the session's. */
async function expectSessionInGoalTree(page: Page, vaultDir: string, session: string): Promise<void> {
  const view = page.locator(".workspace-leaf.mod-active .goal-tree-view")
  await expect(view).toBeVisible()
  await expect(view.locator(".goal-tree-view__ai-pane.ai-pane-container--visible")).toBeVisible()
  await expect(view.locator(".ai-run-pane:not(.is-hidden)")).toBeVisible()
  await expect(view.locator(".goal-tree")).toBeVisible()
  const tasks = path.join(vaultDir, TASK_FOLDER)
  await expect.poll(() => (fs.existsSync(tasks) ? fs.readdirSync(tasks) : [])).toEqual([`${session}.md`])
}

test("AI ▾ → Brainstorm starts a session in the goal tree, not a task", async ({ obsidian }, testInfo) => {
  const { page, vaultDir } = obsidian
  const { cli, argvFile } = fakeClaude(testInfo)
  await enableAiTasks(page, cli, "terminal")
  await turnGoalsOn(page)
  await createNotes(page, { [GOAL_PATH]: "---\nstatus: todo\n---\n\n## Success line\n\n30 sign-ups\n" })
  await openGoalTree(page)
  await pickFromAi(page, "Brainstorm with AI")

  await expect.poll(() => sessionId(page, SESSION), { timeout: 20_000 }).not.toBeNull()
  await expectSessionInGoalTree(page, vaultDir, SESSION)

  // Manual mode (every write asks); the AI hands back a proposal file, like every other session.
  await expect.poll(() => fs.existsSync(argvFile), { timeout: 20_000 }).toBe(true)
  const argv = await readJsonFile<string[]>(argvFile)
  // The same default mode as a task the AI runs.
  expect(argv.slice(0, 2)).toEqual(["--permission-mode", "auto"])
  const prompt = argv[argv.length - 1]
  expect(prompt).toContain(`Brainstorm the TaskChute goal "${GOAL}" with me.`)
  expect(prompt).toContain(`Note: ${path.join(vaultDir, GOAL_PATH)}`)
  expect(prompt).toContain(`write it to ${path.join(vaultDir, ".taskchute", "inbox")}`)
  expect(prompt).toContain("the one thing to do first today")
  expect(prompt).toContain("The proposal file is the only file you write.")
})

test("the goal screen's Brainstorm with AI opens the session in a terminal under the goal screen", async ({ obsidian }, testInfo) => {
  const { page, vaultDir } = obsidian
  const { cli, argvFile } = fakeClaude(testInfo)
  await enableAiTasks(page, cli, "terminal")
  await turnGoalsOn(page)
  await createNotes(page, { [GOAL_PATH]: "---\nstatus: todo\n---\n\n## Success line\n\n30 sign-ups\n" })
  await openTaskChute(page)
  const taskChute = page.locator(".taskchute-view-root")
  await taskChute.locator(".drawer-toggle").click()
  await taskChute.locator('.navigation-nav-item[data-section="goals"]').click()
  const screen = page.locator(".workspace-leaf.mod-active .goals-view")
  await expect(screen.locator(".goals-view__name")).toHaveValue(GOAL)
  await screen.locator(".goals-view__brainstorm").click()
  await expect(page.locator(".ai-launch-picker [data-mode]")).toHaveCount(0)
  await page.locator('[data-ai-start="claude"]').click()

  await expect.poll(() => sessionId(page, SESSION), { timeout: 20_000 }).not.toBeNull()
  // The goal screen stays in front, with the terminal under it; the tree is not opened for it.
  await expect(screen.locator(".goals-view__ai-pane.ai-pane-container--visible")).toBeVisible()
  await expect(screen.locator(".ai-run-pane:not(.is-hidden)")).toBeVisible()
  await expect(page.locator(".goal-tree-view")).toHaveCount(0)
  await expect.poll(() => fs.existsSync(argvFile), { timeout: 20_000 }).toBe(true)
  const prompt = (await readJsonFile<string[]>(argvFile)).slice(-1)[0]
  expect(prompt).toContain(`Brainstorm the TaskChute goal "${GOAL}" with me.`)
  expect(prompt).toContain(`Note: ${path.join(vaultDir, GOAL_PATH)}`)
})

test("the goal picker defaults to Advance: advancing starts a session with the goal path", async ({ obsidian }, testInfo) => {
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
  // Not in the right-click menu: AI is the row's own "AI ▾", apart from +.
  await row.click({ button: "right" })
  await expect(items.first()).toBeVisible()
  await expect(items.filter({ hasText: /with AI/ })).toHaveCount(0)
  await closeMenu(page)
  await pickFromAi(page, "Advance with AI")
  await expect.poll(() => sessionId(page, ADVANCE_SESSION), { timeout: 20_000 }).not.toBeNull()
  await expectSessionInGoalTree(page, vaultDir, ADVANCE_SESSION)

  // The goal note and its goal path go in; the result goes back into the goal note.
  await expect.poll(() => fs.existsSync(argvFile), { timeout: 20_000 }).toBe(true)
  const argv = await readJsonFile<string[]>(argvFile)
  // The same default mode as a task the AI runs.
  expect(argv.slice(0, 2)).toEqual(["--permission-mode", "auto"])
  const prompt = argv[argv.length - 1]
  // The goal path first, then plan C's request.
  expect(prompt).toMatch(/^# Goal path[\s\S]*## 1\. Grow the business[\s\S]*10 sales a month[\s\S]*## 2\. Launch the course[\s\S]*30 sign-ups/)
  expect(prompt).toContain(`Move the TaskChute goal "${GOAL}" forward.`)
  expect(prompt).toContain(`Note: ${path.join(vaultDir, GOAL_PATH)}`)
  expect(prompt).toContain("in `tasks`")
  expect(prompt).not.toContain("target_date")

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

test("without Pro, AI ▾ is still there and its items open the Pro dialog", async ({ obsidian }) => {
  const { page } = obsidian
  await turnGoalsOn(page)
  await createNotes(page, { [GOAL_PATH]: "---\nstatus: todo\n---\n" })
  await openGoalTree(page)
  await page.locator(".goal-tree__row").hover()
  await page.locator(".goal-tree__ai").click()
  await page.locator(".menu .menu-item", { hasText: "Brainstorm with AI" }).click()
  const dialog = page.locator(".modal.taskchute-pro-upgrade-modal")
  await expect(dialog).toBeVisible()
  await expect(dialog).toContainText("Advancing or brainstorming a goal with AI needs TaskChute Plus Pro.")
  expect(await sessionId(page, SESSION)).toBeNull()
})

// With the real Claude Code: talk it through in the terminal, the AI hands
// back a proposal, and TaskChute writes what was agreed into the goal note
// and opens it in a tab. Run with TASKCHUTE_E2E_REAL_CLAUDE=1.
test("with the real Claude Code, the agreed decisions land in the goal note", async ({ obsidian }) => {
  test.skip(process.env.TASKCHUTE_E2E_REAL_CLAUDE !== "1", "set TASKCHUTE_E2E_REAL_CLAUDE=1 to run against the real CLI")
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
  await createNotes(page, { [GOAL_PATH]: "---\nstatus: todo\n---\n\n## Purpose\n\n## Success line\n" })
  await openGoalTree(page)
  await pickFromAi(page, "Brainstorm with AI")

  await expect.poll(() => sessionId(page, SESSION), { timeout: 30_000 }).not.toBeNull()
  const runId = (await sessionId(page, SESSION))!
  await waitForFirstQuestion(page, runId)
  // Claude asks first; answer everything at once and say OK. It may ask more,
  // in plain text or as a list to pick from: give the same answer, and when
  // it waits without asking, tell it again to write.
  const terminal = goalPane(page).locator(`.ai-run-pane__body[data-run-id="${runId}"] .xterm`)
  const reply = async (fresh: string, message: string) => {
    await terminal.click()
    // A list to pick from: its last choice before "Chat about this" is "Type something".
    const typeSomething = /(\d+)\.Typesomething/.exec(fresh)
    if (typeSomething) {
      const first = Number([...fresh.matchAll(/>(\d+)\./g)].pop()?.[1] ?? "1")
      for (let i = first; i < Number(typeSomething[1]); i += 1) await page.keyboard.press("ArrowDown")
    }
    await page.keyboard.type(message)
    await page.keyboard.press("Enter")
    // Let the answered question leave the screen before looking again.
    await new Promise((resolve) => setTimeout(resolve, 4000))
  }
  await reply(
    (await printed(page, runId)).slice(-700),
    "Purpose: sell the course to 30 people. Success line: 30 paid sign-ups. Due: 2026-12-23. " +
      "That is all decided, no child goals needed. OK - write it to the goal note now without asking more.",
  )

  // The default (auto) mode writes without asking; if a write still asks, approve only the proposal file.
  const deadline = Date.now() + 240_000
  let last = ""
  let quietSince = Date.now()
  while (!/## Success line[\s\S]*30/.test(fs.readFileSync(path.join(vaultDir, GOAL_PATH), "utf8"))) {
    if (Date.now() > deadline) throw new Error(`The goal note was not written. Printed: ${(await printed(page, runId)).slice(-800)}`)
    const text = await printed(page, runId)
    // The replay buffer is capped, so look at its end: an open question sits there.
    const fresh = text.slice(-700)
    if (fresh !== last) {
      last = fresh
      quietSince = Date.now()
    }
    if (/Doyouwantto(make|create|write|overwrite)/.test(fresh)) {
      expect(fresh).toMatch(/proposal-[^\s/\\]*\.json/)
      await terminal.click()
      await page.keyboard.press("Enter")
      await new Promise((resolve) => setTimeout(resolve, 4000))
    } else if (await approveCommand(page, runId, fresh.slice(-300))) {
      continue
    } else if (fresh.includes("Entertoselect")) {
      await reply(fresh, "Purpose: sell the course to 30 people. Success line: 30 paid sign-ups. Due: 2026-12-23.")
    } else if (Date.now() - quietSince > 15_000) {
      await reply(fresh, "OK - write it to the goal note now without asking more.")
      quietSince = Date.now()
    }
    await new Promise((resolve) => setTimeout(resolve, 1500))
  }
  const note = fs.readFileSync(path.join(vaultDir, GOAL_PATH), "utf8")
  expect(note).toMatch(/## Purpose[\s\S]*30/)
  expect(note).toContain("status: todo")
  // Nothing else in the goal folder was written.
  const touched = fs.readdirSync(path.join(vaultDir, GOALS))
  expect(touched).toEqual([`${GOAL}.md`])
  // Its text was written, so the goal note opens in a tab beside the goal tree.
  await expect
    .poll(() =>
      page.evaluate(
        (file) =>
          (window.app.workspace.getLeavesOfType("markdown") as { view: { file?: { path: string } | null } }[]).some(
            (leaf) => leaf.view.file?.path === file,
          ),
        GOAL_PATH,
      ),
    )
    .toBe(true)
})
