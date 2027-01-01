import { execFileSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, TASK_FOLDER, enableAiTasks, openTaskChute } from "../../helpers/aiTask"
import { reply, writeFakeAgent } from "../../helpers/fakeAgent"
import { closeMenu } from "../../helpers/menu"
import { createNotes } from "../../helpers/vault"
import { menuRow, startFromAiMenu } from "../../helpers/aiLaunchMenu"

// LEV-433, plan C: "AI ▾ → Advance with AI / Brainstorm with AI" on a goal's
// row starts a Claude Code session about it, as a chat in the right sidebar.
// The screen stays on the goals; the session is a task of the day under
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
  await view.locator('.taskchute-screen-buttons [data-screen="tree"]').click()
  await expect(page.locator(".goal-tree-view")).toBeVisible()
}

/** The goal's row "AI ▾" → `label`. */
async function pickFromAi(page: Page, label: string): Promise<void> {
  const row = page.locator(`.goal-tree__item[data-goal-path="${GOAL_PATH}"] > .goal-tree__row`)
  await row.hover()
  await row.locator(".goal-tree__ai").click()
  await startFromAiMenu(page, { mode: label === "Brainstorm with AI" ? "Brainstorm" : "Advance" })
}

/** The goal tree stays the active view with the chat at its right; the one task note is the session's. */
async function expectSessionInGoalTree(page: Page, vaultDir: string, session: string): Promise<void> {
  const view = page.locator(".workspace-leaf.mod-active .goal-tree-view")
  await expect(view).toBeVisible()
  await expect(page.locator(".mod-right-split .ai-chat__name")).toHaveText(session)
  await expect(view.locator(".goal-tree")).toBeVisible()
  const tasks = path.join(vaultDir, TASK_FOLDER)
  await expect.poll(() => (fs.existsSync(tasks) ? fs.readdirSync(tasks) : [])).toEqual([`${session}.md`])
}

test("AI ▾ → Brainstorm starts a session in the goal tree, not a task", async ({ obsidian, home }) => {
  const { page, vaultDir } = obsidian
  const agent = writeFakeAgent(home!, { turns: [[
    { update: { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "Checking" } } }, reply("Ready."),
  ]] })
  await enableAiTasks(page, agent.cli)
  await turnGoalsOn(page)
  await createNotes(page, { [GOAL_PATH]: "---\nstatus: todo\n---\n\n## Success line\n\n30 sign-ups\n" })
  await openGoalTree(page)
  await pickFromAi(page, "Brainstorm with AI")

  await expect.poll(() => sessionId(page, SESSION), { timeout: 20_000 }).not.toBeNull()
  await expectSessionInGoalTree(page, vaultDir, SESSION)

  // Manual mode (every write asks); the AI hands back a proposal file, like every other session.
  await expect.poll(() => agent.messages().length, { timeout: 20_000 }).toBe(1)
  await expect(page.locator(".mod-right-split .ai-chat__work > summary")).toHaveText("Thoughts")
  // The same default mode as a task the AI runs.
  expect(agent.chosen("mode")).toEqual(["auto"])
  const [prompt] = agent.messages()
  expect(prompt).toContain(`Brainstorm the TaskChute goal "${GOAL}" with me.`)
  expect(prompt).toContain(`Note: ${path.join(vaultDir, GOAL_PATH)}`)
  expect(prompt).toContain(`write it to ${path.join(vaultDir, ".taskchute", "inbox")}`)
  expect(prompt).toContain("the one thing to do first today")
  expect(prompt).toContain("The proposal file is the only file you write.")
})

test("AI ▾ works from the keyboard alone, Enter opening each list", async ({ obsidian, home }) => {
  const { page } = obsidian
  const agent = writeFakeAgent(home!)
  await enableAiTasks(page, agent.cli)
  await turnGoalsOn(page)
  await createNotes(page, { [GOAL_PATH]: "---\nstatus: todo\n---\n" })
  await openGoalTree(page)
  await page.locator(`.goal-tree__item[data-goal-path="${GOAL_PATH}"] .goal-tree__ai`).focus()
  await page.keyboard.press("Enter")
  await expect(menuRow(page, "Brainstorm")).toBeVisible()
  await expect(async () => {
    await page.keyboard.press("ArrowDown")
    await expect(menuRow(page, "Brainstorm")).toHaveClass(/selected/, { timeout: 100 })
  }).toPass()
  await page.keyboard.press("Enter")
  await expect(menuRow(page, "Claude Code")).toHaveClass(/selected/)
  await expect(menuRow(page, "Claude Code")).not.toHaveClass(/is-disabled/)
  await page.keyboard.press("Enter")
  await expect(page.locator(".menu")).toHaveCount(0)
  await expect.poll(() => sessionId(page, SESSION), { timeout: 20_000 }).not.toBeNull()
})

test("AI ▾ stays open when Enter comes again before the list it opened takes the keys", async ({ obsidian, home }) => {
  const { page } = obsidian
  await enableAiTasks(page, writeFakeAgent(home!).cli)
  await turnGoalsOn(page)
  await createNotes(page, { [GOAL_PATH]: "---\nstatus: todo\n---\n" })
  await openGoalTree(page)
  await page.locator(`.goal-tree__item[data-goal-path="${GOAL_PATH}"] .goal-tree__ai`).focus()
  await page.keyboard.press("Enter")
  await expect(async () => {
    await page.keyboard.press("ArrowDown")
    await expect(menuRow(page, "Brainstorm")).toHaveClass(/selected/, { timeout: 100 })
  }).toPass()
  await expect(menuRow(page, "Claude Code")).toHaveCount(0)
  await page.evaluate(() => {
    const press = () => document.activeElement!.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true, cancelable: true }))
    press()
    press()
  })
  await expect(menuRow(page, "Claude Code")).toHaveClass(/selected/)
  await expect(menuRow(page, "Claude Code")).not.toHaveClass(/is-disabled/)
  await page.keyboard.press("Enter")
  await expect.poll(() => sessionId(page, SESSION), { timeout: 20_000 }).not.toBeNull()
})

test("the goal screen's Brainstorm with AI opens the session beside the goal screen", async ({ obsidian, home }) => {
  const { page, vaultDir } = obsidian
  const agent = writeFakeAgent(home!)
  await enableAiTasks(page, agent.cli)
  await turnGoalsOn(page)
  await createNotes(page, { [GOAL_PATH]: "---\nstatus: todo\n---\n\n## Success line\n\n30 sign-ups\n" })
  await openTaskChute(page)
  const taskChute = page.locator(".taskchute-view-root")
  await taskChute.locator(".drawer-toggle").click()
  await taskChute.locator('.navigation-nav-item[data-section="goals"]').click()
  const screen = page.locator(".workspace-leaf.mod-active .goals-view")
  await expect(screen.locator(".goals-view__name")).toHaveValue(GOAL)
  await screen.locator(".goals-view__brainstorm").click()
  await expect(menuRow(page, "Advance")).toHaveCount(0)
  await startFromAiMenu(page)

  await expect.poll(() => sessionId(page, SESSION), { timeout: 20_000 }).not.toBeNull()
  // The goal screen stays in front, with the chat at its right; the tree is not opened for it.
  await expect(page.locator(".mod-right-split .ai-chat__name")).toHaveText(SESSION)
  await expect(page.locator(".mod-root .goals-view")).toBeVisible()
  await expect(page.locator(".goal-tree-view")).toHaveCount(0)
  await expect.poll(() => agent.messages().length, { timeout: 20_000 }).toBe(1)
  const [prompt] = agent.messages()
  expect(prompt).toContain(`Brainstorm the TaskChute goal "${GOAL}" with me.`)
  expect(prompt).toContain(`Note: ${path.join(vaultDir, GOAL_PATH)}`)
})

test("the goal picker defaults to Advance: advancing starts a session with the goal path", async ({ obsidian, home }) => {
  const { page, vaultDir } = obsidian
  const agent = writeFakeAgent(home!)
  await enableAiTasks(page, agent.cli)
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
  await expect.poll(() => agent.messages().length, { timeout: 20_000 }).toBe(1)
  // The same default mode as a task the AI runs.
  expect(agent.chosen("mode")).toEqual(["auto"])
  const [prompt] = agent.messages()
  // The goal path first, then plan C's request.
  expect(prompt).toMatch(/^# Goal path[\s\S]*## 1\. Grow the business[\s\S]*10 sales a month[\s\S]*## 2\. Launch the course[\s\S]*30 sign-ups/)
  expect(prompt).toContain(`Move the TaskChute goal "${GOAL}" forward.`)
  expect(prompt).toContain(`Note: ${path.join(vaultDir, GOAL_PATH)}`)
  expect(prompt).toContain("in `tasks`")
  expect(prompt).not.toContain("target_date")

  // Turning the goal feature off leaves the message.
  await page.evaluate((id) => {
    const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown> }
    plugin.settings.goalFeatureEnabled = false
    for (const leaf of window.app.workspace.getLeavesOfType("taskchute-goal-tree")) {
      ;(leaf as { view: { refresh(): void } }).view.refresh()
    }
  }, PLUGIN_ID)
  const view = page.locator(".goal-tree-view")
  await expect(view.locator(".goal-tree-view__message")).toBeVisible()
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

// With the real Claude Code: talk it through in the chat, the AI hands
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
  await enableAiTasks(page, claude)
  await turnGoalsOn(page)
  await createNotes(page, { [GOAL_PATH]: "---\nstatus: todo\n---\n\n## Purpose\n\n## Success line\n" })
  await openGoalTree(page)
  await pickFromAi(page, "Brainstorm with AI")

  await expect.poll(() => sessionId(page, SESSION), { timeout: 30_000 }).not.toBeNull()
  // Claude asks first; answer everything at once and say OK. It may ask more:
  // tell it again to write. What it asks to be allowed is allowed; what the
  // AI may write is checked on the vault itself.
  const written = () => /## Success line[\s\S]*30/.test(fs.readFileSync(path.join(vaultDir, GOAL_PATH), "utf8"))
  const input = page.locator(".ai-chat__input")
  const allow = page.locator(".ai-chat__card.is-permission .mod-cta")
  let message =
    "Purpose: sell the course to 30 people. Success line: 30 paid sign-ups. Due: 2026-12-23. " +
    "That is all decided, no child goals needed. OK - write it to the goal note now without asking more."
  await expect(async () => {
    if (await allow.count()) await allow.first().click()
    else if (!written() && (await page.locator(".ai-chat__working").count()) === 0 && (await page.locator(".ai-chat__reply").count()) > 0) {
      await input.fill(message)
      await input.press("Enter")
      message = "OK - write it to the goal note now without asking more."
    }
    expect(written()).toBe(true)
  }).toPass({ timeout: 240_000, intervals: [3_000] })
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
