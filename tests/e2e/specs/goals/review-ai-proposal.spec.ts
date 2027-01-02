import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, TASK_FOLDER, enableAiTasks, openTaskChute } from "../../helpers/aiTask"
import { startFromAiMenu } from "../../helpers/aiLaunchMenu"
import { writeFakeAgent } from "../../helpers/fakeAgent"
import { reloadWindow } from "../../helpers/reloadWindow"
import { createNotes } from "../../helpers/vault"

// LEV-648: what the AI proposes in a chat about a goal or a project. New tasks
// and empty sections are written at once; text already there is replaced only
// once the person selected it.

const GOAL = "Launch the course"
const PROJECT = "Site"
const GOAL_PATH = `Goals/${GOAL}.md`
const PROJECT_PATH = `Projects/${PROJECT}.md`
const RULES = "---\ntype: guide\n---\n\nMy rules\n"

/** AI tasks, goals and projects. These live in memory: a window reload needs them again. */
async function applySettings(page: Page, cli: string): Promise<void> {
  await enableAiTasks(page, cli)
  await page.evaluate((id) => {
    const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown> }
    Object.assign(plugin.settings, {
      goalFeatureEnabled: true, goalsFolder: "Goals", projectsFolder: "Projects",
      goalTreeFilter: { states: ["todo", "in-progress", "done"], due: [], kind: [] },
    })
  }, PLUGIN_ID)
}

/** Starts Advance from the tree row at `selector`; the proposal file the AI was told to write. */
async function startSession(page: Page, vaultDir: string, home: string, selector: string): Promise<string> {
  const agent = writeFakeAgent(home)
  await applySettings(page, agent.cli)
  await createNotes(page, {
    [GOAL_PATH]: "---\nstatus: in-progress\n---\n\n## Purpose\n\nMy purpose\n\n## Success line\n\n",
    [PROJECT_PATH]: `---\nstatus: in-progress\ngoal: "[[${GOAL}]]"\n---\n\nMy body\n`,
  })
  await openTaskChute(page)
  const view = page.locator(".taskchute-view-root")
  await view.locator('.taskchute-screen-buttons [data-screen="tree"]').click()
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

const madeTasks = (vaultDir: string) =>
  fs.readdirSync(path.join(vaultDir, TASK_FOLDER)).filter((name) => name.startsWith("Task ")).sort()

/** The person rewrites a note in Obsidian. */
async function editNote(page: Page, note: string, from: string, to: string): Promise<void> {
  await page.evaluate(async ([file, before, after]) => {
    const vault = window.app.vault as unknown as {
      getAbstractFileByPath(path: string): unknown
      process(note: unknown, change: (text: string) => string): Promise<string>
    }
    await vault.process(vault.getAbstractFileByPath(file), (text) => text.replace(before, after))
  }, [note, from, to] as const)
}

/** Fills the instructions note the session gave the project, and returns where it is. */
async function writeRules(page: Page, vaultDir: string): Promise<string> {
  const project = fs.readFileSync(path.join(vaultDir, PROJECT_PATH), "utf8")
  const linked = /ai_instructions: "?\[\[(.+?)(?:\|.*?)?\]\]/.exec(project)
  expect(linked, "the session gave the project its instructions note").not.toBeNull()
  const rulesPath = `${linked![1].replace(/\.md$/, "")}.md`
  await page.evaluate(
    ([file, text]) => (window.app.vault as unknown as { adapter: { write(path: string, data: string): Promise<void> } }).adapter.write(file, text),
    [rulesPath, RULES] as const,
  )
  return path.join(vaultDir, rulesPath)
}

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
    const rules = await writeRules(page, vaultDir)
    propose(proposalPath, {
      target: { kind: "project", name: PROJECT }, tasks: [{ name: "Task A" }],
      update: { content: "Body from the AI", instructions: "Rules from the AI" },
    })

    const review = page.locator(".taskchute-proposal-confirm")
    await expect(review.locator("input")).toHaveCount(2, { timeout: 20_000 })
    await expect.poll(() => fs.existsSync(path.join(vaultDir, TASK_FOLDER, "Task A.md"))).toBe(true)
    expect(bodyOf(path.join(vaultDir, PROJECT_PATH))).toBe("My body")
    expect(bodyOf(rules)).toBe("My rules")

    await review.locator('[data-field="content"]').check()
    await review.locator("button.mod-cta").click()
    await expect(review).toHaveCount(0)
    await expect.poll(() => bodyOf(path.join(vaultDir, PROJECT_PATH))).toBe("Body from the AI")
    expect(bodyOf(rules)).toBe("My rules")
  })

  test("The same proposal sent again makes no second task and leaves what was edited by hand since", async ({ obsidian, home }) => {
    test.setTimeout(120_000)
    const { page, vaultDir } = obsidian
    const proposalPath = await startSession(page, vaultDir, home!, ".goal-tree__row--project")
    const body = () => bodyOf(path.join(vaultDir, PROJECT_PATH))
    const target = { kind: "project", name: PROJECT }
    const proposal = { target, tasks: [{ name: "Task A" }], update: { content: "Body from the AI" } }
    propose(proposalPath, proposal)

    const review = page.locator(".taskchute-proposal-confirm")
    await review.locator('[data-field="content"]').check({ timeout: 20_000 })
    await review.locator("button.mod-cta").click()
    await expect.poll(() => fs.existsSync(proposalPath)).toBe(false)
    expect(body()).toBe("Body from the AI")
    await editNote(page, PROJECT_PATH, "Body from the AI", "My own words")

    propose(proposalPath, proposal)
    await expect.poll(() => fs.existsSync(proposalPath)).toBe(false)
    // The next proposal is taken only after the repeated one was dealt with.
    propose(proposalPath, { target, tasks: [{ name: "Task B" }] })
    await expect.poll(() => madeTasks(vaultDir)).toEqual(["Task A.md", "Task B.md"])
    await expect(review).toHaveCount(0)
    expect(body()).toBe("My own words")
  })

  test("A review closed without a choice is offered when Obsidian opens again, until each part is saved once", async ({ obsidian, home }) => {
    test.setTimeout(180_000)
    const { page, vaultDir } = obsidian
    const proposalPath = await startSession(page, vaultDir, home!, ".goal-tree__row--project")
    const rules = await writeRules(page, vaultDir)
    const body = () => bodyOf(path.join(vaultDir, PROJECT_PATH))
    propose(proposalPath, {
      target: { kind: "project", name: PROJECT }, tasks: [{ name: "Task A" }],
      update: { content: "Body from the AI", instructions: "Rules from the AI" },
    })
    const sent = fs.readFileSync(proposalPath, "utf8")
    const review = page.locator(".taskchute-proposal-confirm")
    await expect(review.locator("input")).toHaveCount(2, { timeout: 20_000 })
    // Cancel would be a choice: to leave both as they are.
    await page.keyboard.press("Escape")
    await expect(review).toHaveCount(0)

    await reloadWindow(page)
    await page.waitForFunction(
      (id) => window.app?.workspace?.layoutReady === true && !!window.app.plugins.plugins[id], PLUGIN_ID, { timeout: 60_000 },
    )
    await applySettings(page, writeFakeAgent(home!).cli)

    const offer = page.locator(".taskchute-proposal-review").last()
    const left = page.locator(".taskchute-proposal-import")
    await offer.click({ timeout: 45_000 })
    await expect(left.locator('[data-field="task-0"]')).toBeDisabled()
    await left.locator('[data-field="content"]').check()
    await left.locator("button.mod-cta").click()
    await expect(left).toHaveCount(0)
    await expect.poll(body).toBe("Body from the AI")
    expect(bodyOf(rules)).toBe("My rules")
    expect(fs.readFileSync(proposalPath, "utf8")).toBe(sent)
    await editNote(page, PROJECT_PATH, "Body from the AI", "My own words")

    await offer.click()
    await expect(left.locator('[data-field="content"]')).toBeDisabled()
    await left.locator('[data-field="instructions"]').check()
    await left.locator("button.mod-cta").click()
    await expect.poll(() => bodyOf(rules)).toBe("Rules from the AI")
    await expect.poll(() => fs.existsSync(proposalPath)).toBe(false)
    expect(body()).toBe("My own words")
    expect(madeTasks(vaultDir)).toEqual(["Task A.md"])
  })
})

test.describe("起動時に残っている AI の案を確認する", () => {
  const complete = ".taskchute/inbox/proposal-101-abcde.json"
  const partial = ".taskchute/inbox/proposal-102-abcde.json"
  const goal = "講座を公開する"
  const note = `Goals/${goal}.md`
  const purpose = "初めての人が自分で学習計画を立てられるようにする"
  const successLine = "受講者が50人に達する"
  const proposal = { version: 1, target: { kind: "goal", name: goal }, tasks: [] }

  test.use({
    language: "ja",
    seedVault: {
      ".obsidian/plugins/taskchute-plus/data.json": JSON.stringify({ goalFeatureEnabled: true, goalsFolder: "Goals" }),
      [note]: `---\nstatus: in-progress\n---\n\n## 目的\n\n${purpose}\n\n## 達成ライン\n\n${successLine}\n`,
      [complete]: JSON.stringify({ ...proposal, update: { purpose } }),
      [partial]: JSON.stringify({ ...proposal, update: { purpose, successLine } }),
    },
  })

  test("反映済みの案は知らせず、手編集後に開き直すと今のノートと違う1項目だけ選んで取り込める", async ({ obsidian }) => {
    const { page, vaultDir } = obsidian
    await expect(page.locator(".taskchute-proposal-notice")).toHaveCount(0)
    const edited = "受講者が10人に達する"
    await editNote(page, note, successLine, edited)
    await reloadWindow(page)
    await page.waitForFunction(
      (id) => window.app?.workspace?.layoutReady === true && !!window.app.plugins.plugins[id], PLUGIN_ID, { timeout: 60_000 },
    )
    const notice = page.locator(".taskchute-proposal-notice")
    await expect(notice).toHaveText(`「${goal}」で今のノートと一致しない AI の案が 1 件あります。`)
    expect(bodyOf(path.join(vaultDir, note))).toContain(edited)
    await page.locator(".taskchute-proposal-review").click()
    const modal = page.locator(".taskchute-proposal-import")
    await expect(modal.getByText("✓ 反映済み")).toBeVisible()
    await expect(modal.locator('[data-field="purpose"]')).toBeDisabled()
    const save = modal.locator("button.mod-cta")
    await expect(save).toBeDisabled()
    await modal.locator('[data-field="successLine"]').check()
    await save.click()
    await expect(modal).toHaveCount(0)
    await expect.poll(() => fs.existsSync(path.join(vaultDir, partial))).toBe(false)
    expect(fs.existsSync(path.join(vaultDir, complete))).toBe(true)
    expect(bodyOf(path.join(vaultDir, note))).toBe(`## 目的\n\n${purpose}\n\n## 達成ライン\n\n${successLine}`)
    await expect(notice).toHaveCount(0)
  })
})
