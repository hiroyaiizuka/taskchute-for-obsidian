import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import {
  PLUGIN_ID,
  TASK_FOLDER,
  completedTaskPaths,
  enableAiTasks,
  openTaskChute,
  readRunningTaskPaths,
  rowState,
  taskRow,
  todayKey,
} from "../../helpers/aiTask"
import { reply, writeFakeAgent } from "../../helpers/fakeAgent"
import { readJsonFile } from "../../helpers/readJsonFile"
import { createNotes } from "../../helpers/vault"
import { startFromAiMenu } from "../../helpers/aiLaunchMenu"

// LEV-607: a conversation with AI started from a goal or a project is a task
// of the day. It runs until the person stops it, and leaves a run log with its
// run id. Going on with the conversation runs the same task again.

const GOALS = "Goals"
const PROJECTS = "Projects"
const GOAL = "Launch the course"
const PROJECT = "Site"
const GOAL_PATH = `${GOALS}/${GOAL}.md`
const PROJECT_PATH = `${PROJECTS}/${PROJECT}.md`

/** The chat ends with its task: ■ on the task's row. */
async function stopTask(page: Page, taskPath: string): Promise<void> {
  await openTaskChute(page)
  await page.locator(`.taskchute-view-root .task-item[data-task-path="${taskPath}"] .play-stop-button.stop`).click()
}

/** × on the chat in the list of all chats, wherever its task is. */
async function closeChat(page: Page, name: string): Promise<void> {
  await page.locator(".ai-chat__back").click()
  await page.locator(".ai-chat__list-tab", { hasText: "All" }).click()
  await page.locator(".ai-chat__row[data-run]", { hasText: name }).getByRole("button", { name: "Stop and close" }).click()
  await page.locator(".modal-container .taskchute-confirm-modal").getByRole("button", { name: "Stop and close" }).click()
}

/** The conversation from the list of chats, gone on with by a message. */
async function goOnFromList(page: Page): Promise<void> {
  await page.evaluate((id) => window.app.commands.executeCommandById(id), `${PLUGIN_ID}:open-session-history`)
  const row = page.locator(".ai-chat__row[data-session]:visible")
  await expect(row).toHaveCount(1)
  await row.click()
  await expect(page.locator(".ai-chat__reply")).toHaveText("Done.", { timeout: 20_000 })
  await page.locator(".ai-chat__input").fill("Go on")
  await page.locator(".ai-chat__input").press("Enter")
}

interface SessionRun {
  id: string
  taskPath: string
  taskId: string | null
  taskName: string
  status: string
  host: string
}

async function runs(page: Page): Promise<SessionRun[]> {
  return page.evaluate((id) => {
    const plugin = window.app.plugins.plugins[id] as {
      aiTaskManager?: { getRuns(): Array<SessionRun & { taskId?: string }> }
    }
    return (plugin.aiTaskManager?.getRuns() ?? []).map((run) => ({
      id: run.id,
      taskPath: run.taskPath,
      taskId: run.taskId ?? null,
      taskName: run.taskName,
      status: run.status,
      host: run.host,
    }))
  }, PLUGIN_ID)
}

/** The run log notes under TaskChute/AI/Logs: their task path, run id and status. */
function runLogs(vaultDir: string): Array<{ taskPath: string; runId: string; status: string }> {
  const root = path.join(vaultDir, "TaskChute", "AI", "Logs")
  if (!fs.existsSync(root)) return []
  const logs: Array<{ taskPath: string; runId: string; status: string }> = []
  for (const entry of fs.readdirSync(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith(".md")) continue
    const text = fs.readFileSync(path.join(entry.parentPath, entry.name), "utf8")
    const field = (key: string) => text.match(new RegExp(`^${key}: "?(.*?)"?$`, "m"))?.[1] ?? ""
    logs.push({ taskPath: field("task_path"), runId: field("run_id"), status: field("status") })
  }
  return logs
}

/** AI tasks, and goals and projects. These live in memory: a window reload needs them again. */
async function applySettings(page: Page, cli: string): Promise<void> {
  await enableAiTasks(page, cli)
  await page.evaluate(
    ([id, goals, projects]) => {
      const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown> }
      plugin.settings.goalFeatureEnabled = true
      plugin.settings.goalsFolder = goals
      plugin.settings.projectsFolder = projects
      plugin.settings.goalTreeFilter = { states: ["todo", "in-progress", "done"], due: [], kind: [] }
    },
    [PLUGIN_ID, GOALS, PROJECTS] as const,
  )
}

/**
 * Obsidian opens again: the window reloads, after the layout is saved as
 * closing Obsidian saves it. A reload alone can come before the save that
 * drops the TaskChute view a session started in, and bring that view back.
 */
async function openAgain(page: Page, cli: string): Promise<void> {
  await page.evaluate(async () => {
    const save = (window.app.workspace as unknown as { requestSaveLayout: { (): void; run(): Promise<void> | void } })
      .requestSaveLayout
    save()
    await save.run()
  })
  await page.reload()
  await page.waitForFunction(() => window.app?.workspace?.layoutReady === true, undefined, { timeout: 60_000 })
  await page.waitForFunction((id) => !!window.app.plugins.plugins[id], PLUGIN_ID, { timeout: 60_000 })
  await applySettings(page, cli)
}

async function setUp(page: Page, cli: string): Promise<void> {
  await applySettings(page, cli)
  await createNotes(page, {
    [GOAL_PATH]: "---\nstatus: in-progress\n---\n\n## Success line\n\n30 sign-ups\n",
    [PROJECT_PATH]: `---\nstatus: in-progress\ngoal: "[[${GOAL}]]"\n---\n`,
  })
}

async function openFromMenu(page: Page, section: "tree" | "goals" | "projects"): Promise<void> {
  await openTaskChute(page)
  const view = page.locator(".taskchute-view-root")
  if (section === "tree") {
    await view.locator('[data-screen="tree"]').click()
    return
  }
  await view.locator(".drawer-toggle").click()
  await view.locator(`.navigation-nav-item[data-section="${section}"]`).click()
}

async function fromTreeRow(page: Page, row: "goal" | "project", mode: "advance" | "brainstorm"): Promise<void> {
  await openFromMenu(page, "tree")
  await onTreeRow(page, row, mode)
}

/** The AI button on a row of the tree in front. */
async function onTreeRow(page: Page, row: "goal" | "project", mode: "advance" | "brainstorm"): Promise<void> {
  const target =
    row === "goal"
      ? page.locator(`.goal-tree__item[data-goal-path="${GOAL_PATH}"] > .goal-tree__row`)
      : page.locator(".goal-tree__row--project")
  await target.hover()
  await target.locator(".goal-tree__ai").click()
  await startFromAiMenu(page, { mode: mode === "advance" ? "Advance" : "Brainstorm" })
}

interface Entry {
  title: string
  link: "goal" | "project"
  linkTo: string
  start(page: Page): Promise<void>
}

const ENTRIES: Entry[] = [
  { title: "Brainstorm on a goal in the tree", link: "goal", linkTo: GOAL, start: (page) => fromTreeRow(page, "goal", "brainstorm") },
  { title: "Advance on a goal in the tree", link: "goal", linkTo: GOAL, start: (page) => fromTreeRow(page, "goal", "advance") },
  {
    title: "Brainstorm on the goals screen",
    link: "goal",
    linkTo: GOAL,
    start: async (page) => {
      await openFromMenu(page, "goals")
      await page.locator(".workspace-leaf.mod-active .goals-view .goals-view__brainstorm").click()
      await startFromAiMenu(page)
    },
  },
  {
    title: "Create with AI for a new goal",
    link: "goal",
    linkTo: "Goal - Grow the list",
    start: async (page) => {
      await openFromMenu(page, "tree")
      await page.locator(".goal-tree-view__create").click()
      const modal = page.locator(".modal")
      await modal.locator(".goal-form-name").fill("Grow the list")
      await modal.locator(".goal-form-create-ai").click()
    },
  },
  { title: "Brainstorm on a project in the tree", link: "project", linkTo: PROJECT, start: (page) => fromTreeRow(page, "project", "brainstorm") },
  { title: "Advance on a project in the tree", link: "project", linkTo: PROJECT, start: (page) => fromTreeRow(page, "project", "advance") },
  {
    title: "AI on a project card of the board",
    link: "project",
    linkTo: PROJECT,
    start: async (page) => {
      await openFromMenu(page, "projects")
      await page.locator(".project-board-card", { hasText: PROJECT }).locator(".project-board-card__ai").click()
      await startFromAiMenu(page)
    },
  },
  {
    title: "Brainstorm with AI in the project instructions",
    link: "project",
    linkTo: PROJECT,
    start: async (page) => {
      await openFromMenu(page, "projects")
      await page.locator(".project-board-card", { hasText: PROJECT }).locator(".project-board-card__menu").click()
      await page.locator(".menu .menu-item", { hasText: "Edit" }).click()
      await page.locator(".project-instructions-input").fill("Check the outline")
      await page.locator(".project-edit-ai").click()
      await startFromAiMenu(page)
    },
  },
  {
    title: "Create with AI for a new project",
    link: "project",
    linkTo: "Project - Shop",
    start: async (page) => {
      await openFromMenu(page, "projects")
      await page.locator(".project-board-view__create").click()
      const modal = page.locator(".modal")
      await modal.locator(".project-edit-title").fill("Shop")
      await modal.locator(".project-edit-ai").click()
    },
  },
]

const shot = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, "-")

/** The day's list in front, as the person sees it, saved under the test's output. */
async function shootTaskList(page: Page, testInfo: { outputPath(name: string): string }, name: string): Promise<void> {
  await openTaskChute(page)
  await page.waitForTimeout(1_500)
  await page.screenshot({ path: testInfo.outputPath(`task-list-${name}.png`) })
}

test.describe("A conversation with AI about a goal or a project is a task of the day", () => {
  for (const entry of ENTRIES) {
    test(`${entry.title} runs as a task until it is stopped, and leaves its run log`, async ({ obsidian, home }, testInfo) => {
      test.setTimeout(180_000)
      const { page, vaultDir } = obsidian
      const agent = writeFakeAgent(home!)
        await setUp(page, agent.cli)
      await openTaskChute(page)
      await shootTaskList(page, testInfo, `${shot(entry.title)}-0-before-start`)

      await entry.start(page)
      await expect.poll(() => agent.messages().length, { timeout: 30_000 }).toBe(1)
      await shootTaskList(page, testInfo, `${shot(entry.title)}-1-while-ai-runs`)

      const [run] = (await runs(page)).filter((candidate) => candidate.host !== "shell")
      expect(run, "the conversation runs as an AI task").toBeDefined()
      expect(run.status).toBe("running")
      expect(run.taskPath.startsWith(`${TASK_FOLDER}/`)).toBe(true)
      expect(path.posix.basename(run.taskPath, ".md")).toBe(run.taskName)
      expect(agent.starts()).toEqual([{ taskId: run.taskId, runId: run.id, cwd: fs.realpathSync(vaultDir) }])
      expect(agent.messages()[0]).toContain(`proposal-${run.taskId}-`)

      const note = fs.readFileSync(path.join(vaultDir, run.taskPath), "utf8")
      expect(note).toContain(`target_date: "${await todayKey(page)}"`)
      expect(note).toContain("ai_task: true")
      expect(note).toContain(`taskId: "${run.taskId}"`)
      expect(note).toContain(`${entry.link}: "[[${entry.linkTo}]]"`)
      expect(note).not.toContain(vaultDir)
      await expect.poll(() => rowState(taskRow(page, run.taskPath)), { timeout: 20_000 }).toBe("running")
      expect(await readRunningTaskPaths(vaultDir)).toEqual([run.taskPath])

      await stopTask(page, run.taskPath)
      await expect.poll(() => rowState(taskRow(page, run.taskPath)), { timeout: 20_000 }).toBe("done")
      await shootTaskList(page, testInfo, `${shot(entry.title)}-2-after-stop`)
      expect(await readRunningTaskPaths(vaultDir)).toEqual([])
      expect(await completedTaskPaths(vaultDir)).toContain(run.taskPath)
      await expect.poll(() => runLogs(vaultDir), { timeout: 20_000 }).toEqual([{ taskPath: run.taskPath, runId: run.id, status: "stopped" }])
    })
  }

  test("Closing the chat ends its task while TaskChute shows another day", async ({ obsidian, home }, testInfo) => {
    test.setTimeout(180_000)
    const { page, vaultDir } = obsidian
    const agent = writeFakeAgent(home!)
    await setUp(page, agent.cli)
    await fromTreeRow(page, "goal", "brainstorm")
    await expect.poll(() => agent.messages().length, { timeout: 30_000 }).toBe(1)
    const [run] = (await runs(page)).filter((candidate) => candidate.host !== "shell")
    expect(run?.taskPath ?? "", "the conversation runs as an AI task").not.toBe("")
    await openTaskChute(page)
    await expect.poll(() => rowState(taskRow(page, run.taskPath)), { timeout: 20_000 }).toBe("running")

    // Tomorrow in front: no TaskChute view shows the running row.
    const arrows = page.locator(".taskchute-view-root .date-nav-arrow")
    await arrows.last().click()
    await expect(taskRow(page, run.taskPath)).toHaveCount(0)
    await closeChat(page, run.taskName)
    await expect.poll(() => completedTaskPaths(vaultDir), { timeout: 20_000 }).toContain(run.taskPath)
    expect(await readRunningTaskPaths(vaultDir)).toEqual([])

    await arrows.first().click()
    await expect.poll(() => rowState(taskRow(page, run.taskPath)), { timeout: 20_000 }).toBe("done")
    await page.screenshot({ path: testInfo.outputPath("task-list-ended-while-another-day-shown.png") })
  })

  test("The conversation is listed under its goal, and another is started from there", async ({ obsidian, home }, testInfo) => {
    const { page } = obsidian
    const agent = writeFakeAgent(home!)
    await setUp(page, agent.cli)
    await fromTreeRow(page, "goal", "brainstorm")
    await expect.poll(() => agent.messages().length, { timeout: 30_000 }).toBe(1)

    await page.locator(".ai-chat__back").click()
    const list = page.locator(".ai-chat__list")
    await list.locator(".ai-chat__list-tab", { hasText: "All" }).click()
    const goal = list.locator(`[data-section="goals"] [data-note="${GOAL_PATH}"]`)
    await expect(goal.locator(".ai-chat__group-name")).toHaveText(`🎯 ${GOAL}`)
    await expect(goal.locator(".ai-chat__row:visible")).toHaveCount(1)
    await expect(list.locator(".ai-chat__row:visible")).toHaveCount(1)
    await page.screenshot({ path: testInfo.outputPath("chats-of-a-goal.png") })

    await goal.getByRole("button", { name: "New chat", exact: true }).click()
    await expect(page.locator(".menu .menu-item-title")).toHaveText(["Brainstorm", "Advance"])
    await page.locator(".menu .menu-item", { hasText: "Advance" }).click()
    await expect.poll(() => agent.messages().length, { timeout: 30_000 }).toBe(2)
    await page.locator(".ai-chat__back").click()
    await expect(goal.locator(".ai-chat__row:visible")).toHaveCount(2)
  })

  test("Reopening the conversation from the history runs the same task again under a new run id", async ({ obsidian, home }, testInfo) => {
    test.setTimeout(180_000)
    const { page, vaultDir } = obsidian
    const agent = writeFakeAgent(home!)
    await setUp(page, agent.cli)
    await fromTreeRow(page, "goal", "brainstorm")
    await expect.poll(() => agent.messages().length, { timeout: 30_000 }).toBe(1)
    const [first] = (await runs(page)).filter((candidate) => candidate.host !== "shell")
    expect(first?.taskPath ?? "", "the first conversation runs as an AI task").not.toBe("")
    await stopTask(page, first.taskPath)
    await expect.poll(() => rowState(taskRow(page, first.taskPath)), { timeout: 20_000 }).toBe("done")

    await openTaskChute(page)
    await goOnFromList(page)
    await expect.poll(() => agent.messages().length, { timeout: 30_000 }).toBe(2)
    await shootTaskList(page, testInfo, "reopen-1-while-ai-runs")

    const reopened = agent.starts().slice(-1)[0]
    expect(agent.received().filter(({ method }) => method === "session/new")).toHaveLength(1)
    expect(reopened.taskId).toBe(first.taskId)
    expect(reopened.runId).not.toBe(first.id)
    const second = (await runs(page)).find((candidate) => candidate.id === reopened.runId)
    expect(second).toMatchObject({ taskPath: first.taskPath, taskId: first.taskId, status: "running" })
    const running = page.locator(`.taskchute-view-root .task-item[data-task-path="${first.taskPath}"] .play-stop-button.stop`)
    await expect(running).toHaveCount(1, { timeout: 20_000 })
    expect(fs.readdirSync(path.join(vaultDir, TASK_FOLDER)).filter((name) => name.endsWith(".md"))).toEqual([path.posix.basename(first.taskPath)])

    await stopTask(page, first.taskPath)
    await expect(running).toHaveCount(0, { timeout: 20_000 })
    await shootTaskList(page, testInfo, "reopen-2-after-ai-ends")
    await expect
      .poll(() => runLogs(vaultDir).map((log) => [log.taskPath, log.runId, log.status]).sort(), { timeout: 20_000 })
      .toEqual([[first.taskPath, first.id, "stopped"], [first.taskPath, reopened.runId, "stopped"]].sort())
  })

  test("Reopening the conversation after Obsidian opened again runs the task again", async ({ obsidian, home }, testInfo) => {
    test.setTimeout(240_000)
    const { page } = obsidian
    const agent = writeFakeAgent(home!)
    await setUp(page, agent.cli)
    await fromTreeRow(page, "goal", "brainstorm")
    await expect.poll(() => agent.messages().length, { timeout: 30_000 }).toBe(1)
    const [first] = (await runs(page)).filter((candidate) => candidate.host !== "shell")
    expect(first?.taskPath ?? "", "the first conversation runs as an AI task").not.toBe("")
    await stopTask(page, first.taskPath)
    await expect.poll(() => rowState(taskRow(page, first.taskPath)), { timeout: 20_000 }).toBe("done")

    await openAgain(page, agent.cli)

    await openTaskChute(page)
    await expect.poll(() => rowState(taskRow(page, first.taskPath)), { timeout: 20_000 }).toBe("done")
    await goOnFromList(page)
    await expect.poll(() => agent.messages().length, { timeout: 30_000 }).toBe(2)
    await shootTaskList(page, testInfo, "reopen-after-restart-while-ai-runs")

    const reopened = agent.starts().slice(-1)[0]
    expect(agent.received().filter(({ method }) => method === "session/new")).toHaveLength(1)
    expect(reopened.taskId).toBe(first.taskId)
    expect(reopened.runId).not.toBe(first.id)
    const second = (await runs(page)).find((candidate) => candidate.id === reopened.runId)
    expect(second).toMatchObject({ taskPath: first.taskPath, taskId: first.taskId, status: "running" })
    const running = page.locator(`.taskchute-view-root .task-item[data-task-path="${first.taskPath}"] .play-stop-button.stop`)
    await expect(running).toHaveCount(1, { timeout: 20_000 })

    await stopTask(page, first.taskPath)
    await expect(running).toHaveCount(0, { timeout: 20_000 })
  })

  test("Reopening a conversation left open when Obsidian closed, on a later day than its timer, runs the task again", async ({ obsidian, home }, testInfo) => {
    test.setTimeout(240_000)
    const { page, vaultDir } = obsidian
    const agent = writeFakeAgent(home!, { turns: [["until-stopped"], [reply("Done.")]] })
    await setUp(page, agent.cli)
    await fromTreeRow(page, "goal", "brainstorm")
    await expect.poll(() => agent.messages().length, { timeout: 30_000 }).toBe(1)
    const [first] = (await runs(page)).filter((candidate) => candidate.host !== "shell")
    expect(first?.taskPath ?? "", "the first conversation runs as an AI task").not.toBe("")
    await expect.poll(() => rowState(taskRow(page, first.taskPath)), { timeout: 20_000 }).toBe("running")

    // The conversation began the day before, so its timer is on that day.
    const dayBefore = await moveTimersToTheDayBefore(page)
    // Obsidian closes with the conversation open, and its agent goes with it.
    await openAgain(page, agent.cli)
    await expect
      .poll(async () => (await runs(page)).find((candidate) => candidate.id === first.id), { timeout: 30_000 })
      .toMatchObject({ status: "interrupted" })

    await openTaskChute(page)
    expect(await timerDates(vaultDir), "today's list leaves the day before's timer where it is").toEqual([dayBefore])
    // It is listed as the chat that was cut off, not also as a past one.
    await page.evaluate((id) => window.app.commands.executeCommandById(id), `${PLUGIN_ID}:open-session-history`)
    await expect(page.locator(".ai-chat__row:visible")).toHaveCount(1)
    await page.locator(`.ai-chat__row[data-run="${first.id}"]`).click()
    await page.getByRole("button", { name: "Continue", exact: true }).click()
    await expect.poll(() => agent.messages().length, { timeout: 30_000 }).toBe(2)
    await shootTaskList(page, testInfo, "reopen-on-a-later-day")

    const reopened = agent.starts().slice(-1)[0]
    expect(agent.received().filter(({ method }) => method === "session/new")).toHaveLength(1)
    expect(reopened.taskId).toBe(first.taskId)
    expect(reopened.runId).not.toBe(first.id)
    const second = (await runs(page)).find((candidate) => candidate.id === reopened.runId)
    expect(second).toMatchObject({ taskPath: first.taskPath, taskId: first.taskId, status: "running" })
    // The day before's timer went back to idle; the one running is today's.
    const today = await todayKey(page)
    await expect.poll(() => timerDates(vaultDir), { timeout: 20_000 }).toEqual([today])
    expect(await completedTaskPaths(vaultDir)).not.toContain(first.taskPath)
    const running = page.locator(`.taskchute-view-root .task-item[data-task-path="${first.taskPath}"] .play-stop-button.stop`)
    await expect(running).toHaveCount(1, { timeout: 20_000 })

    await stopTask(page, first.taskPath)
    await expect(running).toHaveCount(0, { timeout: 20_000 })
  })

  test("A conversation started from the tree while TaskChute waits unloaded behind it runs as a task and ends with its chat", async ({ obsidian, home }, testInfo) => {
    test.setTimeout(240_000)
    const { page, vaultDir } = obsidian
    const agent = writeFakeAgent(home!)
    await setUp(page, agent.cli)
    // The tree opens in TaskChute's tab group, in front of it.
    await openFromMenu(page, "tree")
    expect(await tabs(page)).toEqual({ sameGroup: true, active: "taskchute-goal-tree", taskChuteNotLoaded: [false] })

    // Obsidian opens again: it leaves the TaskChute tab behind the tree unloaded until it is shown.
    await openAgain(page, agent.cli)
    expect(await tabs(page)).toEqual({ sameGroup: true, active: "taskchute-goal-tree", taskChuteNotLoaded: [true] })
    await page.evaluate(() => {
      for (const leaf of window.app.workspace.getLeavesOfType("taskchute-goal-tree")) {
        ;(leaf as { view: { onGoalFeatureSettingsChanged(): void } }).view.onGoalFeatureSettingsChanged()
      }
    })

    await onTreeRow(page, "goal", "brainstorm")
    await expect.poll(() => agent.messages().length, { timeout: 30_000 }).toBe(1)
    const [run] = (await runs(page)).filter((candidate) => candidate.host !== "shell")
    expect(run).toMatchObject({ status: "running", taskId: agent.starts()[0].taskId })
    expect(fs.existsSync(path.join(vaultDir, run.taskPath)), "the task's note stays").toBe(true)
    await expect.poll(() => readRunningTaskPaths(vaultDir), { timeout: 20_000 }).toEqual([run.taskPath])
    await expect(page.locator(".notice", { hasText: "Could not start working on the goal with AI." })).toHaveCount(0)

    await closeChat(page, run.taskName)
    await expect.poll(() => completedTaskPaths(vaultDir), { timeout: 20_000 }).toContain(run.taskPath)
    expect(await readRunningTaskPaths(vaultDir)).toEqual([])
    // The stop ran in a TaskChute view of its own, in the background, which closes once the stop is done.
    await expect
      .poll(async () => (await tabs(page)).taskChuteNotLoaded, { message: "nothing loaded the TaskChute tab meanwhile", timeout: 10_000 })
      .toEqual([true])

    await openTaskChute(page)
    await expect.poll(() => rowState(taskRow(page, run.taskPath)), { timeout: 20_000 }).toBe("done")
    await page.screenshot({ path: testInfo.outputPath("task-list-started-while-taskchute-unloaded.png") })
  })
})

/** Whether the TaskChute and tree tabs share a group, which one is current, and which TaskChute tabs Obsidian has not loaded yet. */
async function tabs(page: Page): Promise<{ sameGroup: boolean; active: string | null; taskChuteNotLoaded: boolean[] }> {
  return page.evaluate(() => {
    type Leaf = { parent?: unknown; isDeferred: boolean; view: { getViewType(): string } }
    const workspace = window.app.workspace as unknown as {
      getLeavesOfType(type: string): Leaf[]
      getMostRecentLeaf(): Leaf | null
    }
    const taskChuteTabs = workspace.getLeavesOfType("taskchute-view")
    const [tree] = workspace.getLeavesOfType("taskchute-goal-tree")
    return {
      sameGroup: taskChuteTabs.length > 0 && !!tree && taskChuteTabs[0].parent === tree.parent,
      active: workspace.getMostRecentLeaf()?.view.getViewType() ?? null,
      taskChuteNotLoaded: taskChuteTabs.map((leaf) => leaf.isDeferred),
    }
  })
}

/** Moves every running timer to the day before, as if it had started then. Resolves with that day's key. */
async function moveTimersToTheDayBefore(page: Page): Promise<string> {
  return page.evaluate(async () => {
    const file = "TaskChute/Logs/running-task.json"
    const adapter = window.app.vault.adapter as unknown as {
      read(path: string): Promise<string>
      write(path: string, data: string): Promise<void>
    }
    const timers = JSON.parse(await adapter.read(file)) as Array<{ startTime: string; date: string }>
    const dayKey = (at: Date) =>
      `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, "0")}-${String(at.getDate()).padStart(2, "0")}`
    let moved = ""
    for (const timer of timers) {
      const start = new Date(Date.parse(timer.startTime) - 24 * 60 * 60 * 1000)
      timer.startTime = start.toISOString()
      timer.date = moved = dayKey(start)
    }
    await adapter.write(file, JSON.stringify(timers))
    return moved
  })
}

/** The board dates of the timers in running-task.json. */
async function timerDates(vaultDir: string): Promise<string[]> {
  const file = path.join(vaultDir, "TaskChute", "Logs", "running-task.json")
  if (!fs.existsSync(file)) return []
  const parsed = await readJsonFile(file)
  return (Array.isArray(parsed) ? parsed : []).map((entry) => String((entry as { date?: unknown }).date))
}
