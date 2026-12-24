import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, TASK_FOLDER, enableAiTasks, openTaskChute } from "../../helpers/aiTask"
import { startFromAiMenu } from "../../helpers/aiLaunchMenu"
import { writeFakeAgent } from "../../helpers/fakeAgent"
import { createNotes } from "../../helpers/vault"

// LEV-648: what the AI proposes in a chat about a goal or a project. New tasks
// and empty sections are written at once; text already there is replaced only
// once the person selected it.

const GOAL = "Launch the course"
const PROJECT = "Site"
const GOAL_PATH = `Goals/${GOAL}.md`
const PROJECT_PATH = `Projects/${PROJECT}.md`
const RULES = "---\ntype: guide\n---\n\nMy rules\n"

/** Starts Advance from the tree row at `selector`; the proposal file the AI was told to write. */
async function startSession(page: Page, vaultDir: string, home: string, selector: string): Promise<string> {
  const agent = writeFakeAgent(home)
  await enableAiTasks(page, agent.cli)
  await page.evaluate((id) => {
    const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown> }
    Object.assign(plugin.settings, {
      goalFeatureEnabled: true, goalsFolder: "Goals", projectsFolder: "Projects",
      goalTreeFilter: { states: ["todo", "in-progress", "done"], due: [], kind: [] },
    })
  }, PLUGIN_ID)
  await createNotes(page, {
    [GOAL_PATH]: "---\nstatus: in-progress\n---\n\n## Purpose\n\nMy purpose\n\n## Success line\n\n",
    [PROJECT_PATH]: `---\nstatus: in-progress\ngoal: "[[${GOAL}]]"\n---\n\nMy body\n`,
  })
  await openTaskChute(page)
  const view = page.locator(".taskchute-view-root")
  await view.locator(".drawer-toggle").click()
  await view.locator('.navigation-nav-item[data-section="tree"]').click()
  const row = page.locator(selector)
  await row.hover()
  await row.locator(".goal-tree__ai").click()
  await startFromAiMenu(page, { mode: "Advance" })
  await expect.poll(() => agent.messages()[0] ?? "", { timeout: 30_000 }).toMatch(/proposal-tc-task-[\w-]+\.json/)
  const name = agent.messages()[0].match(/proposal-tc-task-[\w-]+\.json/)![0]
  return path.join(vaultDir, ".taskchute", "inbox", name)
}

/** The AI writes the proposal file, whole at once. */
function propose(proposalPath: string, proposal: object): void {
  fs.mkdirSync(path.dirname(proposalPath), { recursive: true })
  fs.writeFileSync(`${proposalPath}.part`, JSON.stringify({ version: 1, tasks: [], ...proposal }))
  fs.renameSync(`${proposalPath}.part`, proposalPath)
}

const bodyOf = (file: string) => fs.readFileSync(file, "utf8").replace(/^---\n[\s\S]*?\n---\n/, "").trim()

test.describe("Review what the AI proposes for a goal or a project", () => {
  test("What the AI proposes for a goal is written to its empty sections, and replaces a written one only once selected", async ({ obsidian, home }) => {
    test.setTimeout(120_000)
    const { page, vaultDir } = obsidian
    const proposalPath = await startSession(page, vaultDir, home!, `.goal-tree__item[data-goal-path="${GOAL_PATH}"] > .goal-tree__row`)
    const goal = () => bodyOf(path.join(vaultDir, GOAL_PATH))
    propose(proposalPath, {
      target: { kind: "goal", name: GOAL }, tasks: [{ name: "Task A" }], update: { purpose: "Purpose from the AI", successLine: "50 sign-ups" },
    })

    const review = page.locator(".taskchute-proposal-confirm")
    await expect(review.locator("input")).toHaveCount(1, { timeout: 20_000 })
    await expect.poll(() => fs.existsSync(path.join(vaultDir, TASK_FOLDER, "Task A.md"))).toBe(true)
    await expect.poll(goal).toContain("50 sign-ups")
    expect(goal()).toContain("My purpose")

    await review.locator('[data-field="purpose"]').check()
    await review.locator("button.mod-cta").click()
    await expect(review).toHaveCount(0)
    await expect.poll(goal).toContain("Purpose from the AI")
    expect(goal()).not.toContain("My purpose")
    await expect.poll(() => fs.existsSync(proposalPath)).toBe(false)
  })

  test("What the AI proposes for a project note and its instructions waits until it is selected and saved", async ({ obsidian, home }) => {
    test.setTimeout(120_000)
    const { page, vaultDir } = obsidian
    const proposalPath = await startSession(page, vaultDir, home!, ".goal-tree__row--project")
    const project = () => fs.readFileSync(path.join(vaultDir, PROJECT_PATH), "utf8")
    const linked = /ai_instructions: "?\[\[(.+?)(?:\|.*?)?\]\]/.exec(project())
    expect(linked, "the session gave the project its instructions note").not.toBeNull()
    const rulesPath = `${linked![1].replace(/\.md$/, "")}.md`
    await page.evaluate(
      ([file, text]) => (window.app.vault as unknown as { adapter: { write(path: string, data: string): Promise<void> } }).adapter.write(file, text),
      [rulesPath, RULES] as const,
    )
    propose(proposalPath, {
      target: { kind: "project", name: PROJECT }, tasks: [{ name: "Task A" }],
      update: { content: "Body from the AI", instructions: "Rules from the AI" },
    })

    const review = page.locator(".taskchute-proposal-confirm")
    await expect(review.locator("input")).toHaveCount(2, { timeout: 20_000 })
    await expect.poll(() => fs.existsSync(path.join(vaultDir, TASK_FOLDER, "Task A.md"))).toBe(true)
    expect(bodyOf(path.join(vaultDir, PROJECT_PATH))).toBe("My body")
    expect(bodyOf(path.join(vaultDir, rulesPath))).toBe("My rules")

    await review.locator('[data-field="content"]').check()
    await review.locator("button.mod-cta").click()
    await expect(review).toHaveCount(0)
    await expect.poll(() => bodyOf(path.join(vaultDir, PROJECT_PATH))).toBe("Body from the AI")
    expect(bodyOf(path.join(vaultDir, rulesPath))).toBe("My rules")
  })
})
