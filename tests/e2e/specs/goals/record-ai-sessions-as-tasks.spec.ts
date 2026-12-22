import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import {
  PLUGIN_ID,
  TASK_FOLDER,
  brokerPid,
  completedTaskPaths,
  enableAiTasks,
  openTaskChute,
  processAlive,
  readRunningTaskPaths,
  rowState,
  skipOnWindows,
  taskRow,
  todayKey,
  writeNodeCli,
} from "../../helpers/aiTask"
import { readJsonFile } from "../../helpers/readJsonFile"
import { createNotes } from "../../helpers/vault"

// LEV-607: a conversation with AI started from a goal or a project is a task
// of the day. It runs while the AI runs, ends when the AI's CLI ends (the
// terminal goes on as a shell), and leaves a run log with its run id.
// Reopening the conversation runs the same task again.

const GOALS = "Goals"
const PROJECTS = "Projects"
const GOAL = "Launch the course"
const PROJECT = "Site"
const GOAL_PATH = `${GOALS}/${GOAL}.md`
const PROJECT_PATH = `${PROJECTS}/${PROJECT}.md`

interface Start {
  argv: string[]
  taskId: string | null
  runId: string | null
  cwd: string
  /** The shell the CLI runs in, which writes when the CLI ended. */
  shell: number
}

/**
 * A stand-in Claude Code. Each start records its arguments and the ids
 * TaskChute hands it, and writes its conversation where Claude Code keeps
 * them, so the session history lists it. It exits when `stop` appears.
 */
function fakeClaude(testInfo: { outputPath(name: string): string }, home: string) {
  const dir = testInfo.outputPath("fake")
  const starts = path.join(dir, "starts.jsonl")
  const stop = path.join(dir, "stop")
  const cli = writeNodeCli(dir, "claude", [
    `const fs = require("node:fs"), path = require("node:path"), crypto = require("node:crypto")`,
    `const argv = process.argv.slice(2)`,
    `fs.appendFileSync(${JSON.stringify(starts)}, JSON.stringify({ argv, taskId: process.env.TCO_TASK_ID ?? null, runId: process.env.TCO_RUN_ID ?? null, cwd: process.cwd(), shell: process.ppid }) + "\\n")`,
    `if (!argv.includes("--resume")) {`,
    `  const file = path.join(${JSON.stringify(home)}, ".claude", "projects", "e2e", crypto.randomUUID() + ".jsonl")`,
    `  fs.mkdirSync(path.dirname(file), { recursive: true })`,
    `  const line = (value) => JSON.stringify(value) + "\\n"`,
    `  fs.writeFileSync(file, line({ type: "user", cwd: process.cwd(), message: { role: "user", content: argv[argv.length - 1] } }) + line({ type: "ai-title", aiTitle: "Fake conversation" }))`,
    `}`,
    `console.log("fake claude ready")`,
    `const timer = setInterval(() => {`,
    `  if (!fs.existsSync(${JSON.stringify(stop)})) return`,
    `  fs.rmSync(${JSON.stringify(stop)}, { force: true })`,
    `  clearInterval(timer)`,
    `  process.exit(0)`,
    `}, 200)`,
  ].join("\n"))
  const read = (): Start[] =>
    fs.existsSync(starts)
      ? fs.readFileSync(starts, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line) as Start)
      : []
  return { cli, starts: read, stop: () => fs.writeFileSync(stop, "") }
}

/** A quiet login shell, so `exit` reaches a prompt and not a first-run wizard. */
function quietShell(home: string): void {
  for (const rc of [".zshrc", ".bashrc", ".bash_profile"]) fs.writeFileSync(path.join(home, rc), "PS1='e2e$ '\nPROMPT='e2e$ '\n")
}

const LIVE = ["starting", "running", "stopping"]

/** The AI's CLI exits, as with /exit: its terminal goes on as a login shell. */
async function endCli(page: Page, fake: { stop(): void }, runId: string): Promise<SessionRun | undefined> {
  const run = async () => (await runs(page)).find((candidate) => candidate.id === runId)
  fake.stop()
  await expect.poll(async () => (await run())?.cliEndedAt, { timeout: 40_000 }).toEqual(expect.any(Number))
  return run()
}

/** The shell left in the terminal is closed with `exit`. Resolves with the run's status. */
async function closeShell(page: Page, runId: string): Promise<string | undefined> {
  const status = async () => (await runs(page)).find((candidate) => candidate.id === runId)?.status
  await expect
    .poll(
      async () => {
        const now = await status()
        if (now && LIVE.includes(now)) {
          await page.evaluate(
            ([id, run]) =>
              (window.app.plugins.plugins[id] as { aiTaskManager: { sendTerminalInput(runId: string, data: string): void } })
                .aiTaskManager.sendTerminalInput(run, "exit\r"),
            [PLUGIN_ID, runId] as const,
          )
        }
        return now
      },
      { timeout: 40_000, intervals: [2_000] },
    )
    .not.toMatch(/^(starting|running|stopping)$/)
  return status()
}

interface SessionRun {
  id: string
  taskPath: string
  taskId: string | null
  taskName: string
  status: string
  host: string
  endedAt: number | null
  cliEndedAt: number | null
}

async function runs(page: Page): Promise<SessionRun[]> {
  return page.evaluate((id) => {
    const plugin = window.app.plugins.plugins[id] as {
      aiTaskManager?: { getRuns(): Array<SessionRun & { taskId?: string; endedAt?: number; cliEndedAt?: number }> }
    }
    return (plugin.aiTaskManager?.getRuns() ?? []).map((run) => ({
      id: run.id,
      taskPath: run.taskPath,
      taskId: run.taskId ?? null,
      taskName: run.taskName,
      status: run.status,
      host: run.host,
      endedAt: run.endedAt ?? null,
      cliEndedAt: run.cliEndedAt ?? null,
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

/** AI tasks in terminals, and goals and projects. These live in memory: a window reload needs them again. */
async function applySettings(page: Page, cli: string): Promise<void> {
  await enableAiTasks(page, cli, "terminal")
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
  await view.locator(".drawer-toggle").click()
  await view.locator(`.navigation-nav-item[data-section="${section}"]`).click()
}

/** The picker's start button, Brainstorm chosen first when the picker offers modes. */
async function startFromPicker(page: Page, mode: "advance" | "brainstorm" | null): Promise<void> {
  const panel = page.locator(".ai-launch-picker")
  await expect(panel).toBeVisible()
  if (mode) await panel.locator(`[data-mode="${mode}"]`).click()
  await panel.locator('[data-ai-start="claude"]').click()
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
  await startFromPicker(page, mode)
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
      await startFromPicker(page, null)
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
      await startFromPicker(page, null)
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
      await startFromPicker(page, null)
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
      const panel = page.locator(".ai-launch-picker")
      if (await panel.isVisible().catch(() => false)) await startFromPicker(page, null)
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
    test(`${entry.title} runs as a task until the AI ends, and leaves its run log`, async ({ obsidian, home }, testInfo) => {
      test.setTimeout(180_000)
      const { page, vaultDir } = obsidian
      const fake = fakeClaude(testInfo, home!)
      quietShell(home!)
      await setUp(page, fake.cli)
      await openTaskChute(page)
      await shootTaskList(page, testInfo, `${shot(entry.title)}-0-before-start`)

      await entry.start(page)
      await expect.poll(() => fake.starts().length, { timeout: 30_000 }).toBe(1)
      await shootTaskList(page, testInfo, `${shot(entry.title)}-1-while-ai-runs`)

      const [run] = (await runs(page)).filter((candidate) => candidate.host !== "shell")
      expect(run, "the conversation runs as an AI task").toBeDefined()
      expect(run.status).toBe("running")
      expect(run.taskPath.startsWith(`${TASK_FOLDER}/`)).toBe(true)
      expect(path.posix.basename(run.taskPath, ".md")).toBe(run.taskName)
      const [started] = fake.starts()
      expect(started).toMatchObject({ taskId: run.taskId, runId: run.id, cwd: vaultDir })
      expect(started.argv[started.argv.length - 1]).toContain(`proposal-${run.taskId}-`)

      const note = fs.readFileSync(path.join(vaultDir, run.taskPath), "utf8")
      expect(note).toContain(`target_date: "${await todayKey(page)}"`)
      expect(note).toContain("ai_task: true")
      expect(note).toContain(`taskId: "${run.taskId}"`)
      expect(note).toContain(`${entry.link}: "[[${entry.linkTo}]]"`)
      expect(note).not.toContain(vaultDir)
      await expect.poll(() => rowState(taskRow(page, run.taskPath)), { timeout: 20_000 }).toBe("running")
      expect(await readRunningTaskPaths(vaultDir)).toEqual([run.taskPath])

      // The CLI ends: the task ends with it, while its terminal goes on as a shell.
      expect(await endCli(page, fake, run.id)).toMatchObject({ status: "running" })
      await expect.poll(() => rowState(taskRow(page, run.taskPath)), { timeout: 20_000 }).toBe("done")
      await shootTaskList(page, testInfo, `${shot(entry.title)}-2-after-ai-ends`)
      expect(await readRunningTaskPaths(vaultDir)).toEqual([])
      expect(await completedTaskPaths(vaultDir)).toContain(run.taskPath)
      const logged = [{ taskPath: run.taskPath, runId: run.id, status: "succeeded" }]
      await expect.poll(() => runLogs(vaultDir), { timeout: 20_000 }).toEqual(logged)

      // Closing that shell later adds nothing.
      expect(await closeShell(page, run.id)).toBe("succeeded")
      await page.waitForTimeout(2_000)
      expect(runLogs(vaultDir)).toEqual(logged)
      expect(await readRunningTaskPaths(vaultDir)).toEqual([])
    })
  }

  test("The task ends with the AI while TaskChute shows another day", async ({ obsidian, home }, testInfo) => {
    test.setTimeout(180_000)
    const { page, vaultDir } = obsidian
    const fake = fakeClaude(testInfo, home!)
    quietShell(home!)
    await setUp(page, fake.cli)
    await fromTreeRow(page, "goal", "brainstorm")
    await expect.poll(() => fake.starts().length, { timeout: 30_000 }).toBe(1)
    const [run] = (await runs(page)).filter((candidate) => candidate.host !== "shell")
    expect(run?.taskPath ?? "", "the conversation runs as an AI task").not.toBe("")
    await openTaskChute(page)
    await expect.poll(() => rowState(taskRow(page, run.taskPath)), { timeout: 20_000 }).toBe("running")

    // Tomorrow in front: no TaskChute view shows the running row.
    const arrows = page.locator(".taskchute-view-root .date-nav-arrow")
    await arrows.last().click()
    await expect(taskRow(page, run.taskPath)).toHaveCount(0)
    expect(await endCli(page, fake, run.id)).toMatchObject({ status: "running" })
    await expect.poll(() => completedTaskPaths(vaultDir), { timeout: 20_000 }).toContain(run.taskPath)
    expect(await readRunningTaskPaths(vaultDir)).toEqual([])

    await arrows.first().click()
    await expect.poll(() => rowState(taskRow(page, run.taskPath)), { timeout: 20_000 }).toBe("done")
    await page.screenshot({ path: testInfo.outputPath("task-list-ended-while-another-day-shown.png") })
  })

  test("Reopening the conversation from the history runs the same task again under a new run id", async ({ obsidian, home }, testInfo) => {
    test.setTimeout(180_000)
    const { page, vaultDir } = obsidian
    const fake = fakeClaude(testInfo, home!)
    quietShell(home!)
    await setUp(page, fake.cli)
    await fromTreeRow(page, "goal", "brainstorm")
    await expect.poll(() => fake.starts().length, { timeout: 30_000 }).toBe(1)
    const [first] = (await runs(page)).filter((candidate) => candidate.host !== "shell")
    expect(first?.taskPath ?? "", "the first conversation runs as an AI task").not.toBe("")
    // Its shell stays open: the task ended with the CLI, so it can run again.
    await endCli(page, fake, first.id)
    await expect.poll(() => rowState(taskRow(page, first.taskPath)), { timeout: 20_000 }).toBe("done")

    await openTaskChute(page)
    await page.evaluate((id) => window.app.commands.executeCommandById(id), `${PLUGIN_ID}:open-session-history`)
    const row = page.locator(".ai-session-history__row", { hasText: "Fake conversation" })
    await expect(row).toHaveCount(1)
    await row.locator(".ai-session-history__resume").click()
    await expect.poll(() => fake.starts().length, { timeout: 30_000 }).toBe(2)
    await shootTaskList(page, testInfo, "reopen-1-while-ai-runs")

    const reopened = fake.starts()[1]
    expect(reopened.argv[0]).toBe("--resume")
    expect(reopened.taskId).toBe(first.taskId)
    expect(reopened.runId).not.toBe(first.id)
    const second = (await runs(page)).find((candidate) => candidate.id === reopened.runId)
    expect(second).toMatchObject({ taskPath: first.taskPath, taskId: first.taskId, status: "running" })
    const running = page.locator(`.taskchute-view-root .task-item[data-task-path="${first.taskPath}"] .play-stop-button.stop`)
    await expect(running).toHaveCount(1, { timeout: 20_000 })
    expect(fs.readdirSync(path.join(vaultDir, TASK_FOLDER)).filter((name) => name.endsWith(".md"))).toEqual([path.posix.basename(first.taskPath)])

    await endCli(page, fake, reopened.runId!)
    await expect(running).toHaveCount(0, { timeout: 20_000 })
    await shootTaskList(page, testInfo, "reopen-2-after-ai-ends")
    expect(await closeShell(page, first.id)).toBe("succeeded")
    expect(await closeShell(page, reopened.runId!)).toBe("succeeded")
    await expect
      .poll(() => runLogs(vaultDir).map((log) => [log.taskPath, log.runId, log.status]).sort(), { timeout: 20_000 })
      .toEqual([[first.taskPath, first.id, "succeeded"], [first.taskPath, reopened.runId, "succeeded"]].sort())
  })

  test("Reopening the conversation after Obsidian opened again without its shell runs the task again", async ({ obsidian, home }, testInfo) => {
    test.setTimeout(240_000)
    const { page } = obsidian
    const fake = fakeClaude(testInfo, home!)
    quietShell(home!)
    await setUp(page, fake.cli)
    await fromTreeRow(page, "goal", "brainstorm")
    await expect.poll(() => fake.starts().length, { timeout: 30_000 }).toBe(1)
    const [first] = (await runs(page)).filter((candidate) => candidate.host !== "shell")
    expect(first?.taskPath ?? "", "the first conversation runs as an AI task").not.toBe("")
    const ended = await endCli(page, fake, first.id)
    await expect.poll(() => rowState(taskRow(page, first.taskPath)), { timeout: 20_000 }).toBe("done")

    // Obsidian closes with the shell's tab still open, and its terminals go with it.
    const broker = await brokerPid(page)
    expect(broker, "the session's terminal runs in the broker").not.toBeNull()
    process.kill(broker!, "SIGKILL")
    await expect.poll(() => processAlive(broker!), { timeout: 30_000 }).toBe(false)
    await openAgain(page, fake.cli)
    await expect
      .poll(async () => (await runs(page)).find((candidate) => candidate.id === first.id), { timeout: 30_000 })
      .toMatchObject({ status: "interrupted", cliEndedAt: ended!.cliEndedAt })

    await openTaskChute(page)
    await expect.poll(() => rowState(taskRow(page, first.taskPath)), { timeout: 20_000 }).toBe("done")
    await page.evaluate((id) => window.app.commands.executeCommandById(id), `${PLUGIN_ID}:open-session-history`)
    const row = page.locator(".ai-session-history__row", { hasText: "Fake conversation" })
    await expect(row).toHaveCount(1)
    await row.locator(".ai-session-history__resume").click()
    await expect.poll(() => fake.starts().length, { timeout: 30_000 }).toBe(2)
    await shootTaskList(page, testInfo, "reopen-after-restart-while-ai-runs")

    const reopened = fake.starts()[1]
    expect(reopened.argv[0]).toBe("--resume")
    expect(reopened.taskId).toBe(first.taskId)
    expect(reopened.runId).not.toBe(first.id)
    const second = (await runs(page)).find((candidate) => candidate.id === reopened.runId)
    expect(second).toMatchObject({ taskPath: first.taskPath, taskId: first.taskId, status: "running" })
    const running = page.locator(`.taskchute-view-root .task-item[data-task-path="${first.taskPath}"] .play-stop-button.stop`)
    await expect(running).toHaveCount(1, { timeout: 20_000 })

    await endCli(page, fake, reopened.runId!)
    await expect(running).toHaveCount(0, { timeout: 20_000 })
    expect(await closeShell(page, reopened.runId!)).toBe("succeeded")
  })

  test("Reopening a conversation left open when Obsidian closed, on a later day than its timer, runs the task again", async ({ obsidian, home }, testInfo) => {
    test.setTimeout(240_000)
    const { page, vaultDir } = obsidian
    const fake = fakeClaude(testInfo, home!)
    quietShell(home!)
    await setUp(page, fake.cli)
    await fromTreeRow(page, "goal", "brainstorm")
    await expect.poll(() => fake.starts().length, { timeout: 30_000 }).toBe(1)
    const [first] = (await runs(page)).filter((candidate) => candidate.host !== "shell")
    expect(first?.taskPath ?? "", "the first conversation runs as an AI task").not.toBe("")
    await expect.poll(() => rowState(taskRow(page, first.taskPath)), { timeout: 20_000 }).toBe("running")

    // The conversation began the day before, so its timer is on that day.
    const dayBefore = await moveTimersToTheDayBefore(page)
    // Obsidian closes with the conversation open, and its terminals go with it.
    const broker = await brokerPid(page)
    expect(broker, "the session's terminal runs in the broker").not.toBeNull()
    process.kill(broker!, "SIGKILL")
    await expect.poll(() => processAlive(broker!), { timeout: 30_000 }).toBe(false)
    await openAgain(page, fake.cli)
    await expect
      .poll(async () => (await runs(page)).find((candidate) => candidate.id === first.id), { timeout: 30_000 })
      .toMatchObject({ status: "interrupted", cliEndedAt: null })

    await openTaskChute(page)
    expect(await timerDates(vaultDir), "today's list leaves the day before's timer where it is").toEqual([dayBefore])
    await page.evaluate((id) => window.app.commands.executeCommandById(id), `${PLUGIN_ID}:open-session-history`)
    const row = page.locator(".ai-session-history__row", { hasText: "Fake conversation" })
    await expect(row).toHaveCount(1)
    await row.locator(".ai-session-history__resume").click()
    await expect.poll(() => fake.starts().length, { timeout: 30_000 }).toBe(2)
    await shootTaskList(page, testInfo, "reopen-on-a-later-day")

    const reopened = fake.starts()[1]
    expect(reopened.argv[0]).toBe("--resume")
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

    await endCli(page, fake, reopened.runId!)
    await expect(running).toHaveCount(0, { timeout: 20_000 })
    expect(await closeShell(page, reopened.runId!)).toBe("succeeded")
  })

  test("Reopening a conversation past midnight, just after its terminal died, leaves the new run going and closes the old one at its end", async ({ obsidian, home }, testInfo) => {
    skipOnWindows("The test kills the shell that would write the CLI's end; on Windows no shell writes it")
    test.setTimeout(240_000)
    const { page, vaultDir } = obsidian
    const fake = fakeClaude(testInfo, home!)
    quietShell(home!)
    await setUp(page, fake.cli)
    await fromTreeRow(page, "goal", "brainstorm")
    await expect.poll(() => fake.starts().length, { timeout: 30_000 }).toBe(1)
    const [first] = (await runs(page)).filter((candidate) => candidate.host !== "shell")
    expect(first?.taskPath ?? "", "the first conversation runs as an AI task").not.toBe("")
    await openTaskChute(page)
    await expect.poll(() => rowState(taskRow(page, first.taskPath)), { timeout: 20_000 }).toBe("running")

    // The conversation began the day before, so today's list, read again, does not show its timer.
    const dayBefore = await moveTimersToTheDayBefore(page)
    const arrows = page.locator(".taskchute-view-root .date-nav-arrow")
    await arrows.last().click()
    await expect(taskRow(page, first.taskPath)).toHaveCount(0)
    await arrows.first().click()
    await expect.poll(() => rowState(taskRow(page, first.taskPath)), { timeout: 20_000 }).toMatch(/^(idle|missing)$/)

    // Its terminal dies before the CLI's end is written, and the view that closes its task is slow to open.
    const release = await holdNextBackgroundView(page)
    process.kill(fake.starts()[0].shell, "SIGKILL")
    const old = async () => (await runs(page)).find((candidate) => candidate.id === first.id)
    await expect.poll(old, { timeout: 30_000 }).toMatchObject({ status: "failed", cliEndedAt: null, endedAt: expect.any(Number) })
    const ended = await clockTime(page, (await old())!.endedAt!)
    await page.waitForTimeout(2_000)

    await page.evaluate((id) => window.app.commands.executeCommandById(id), `${PLUGIN_ID}:open-session-history`)
    const row = page.locator(".ai-session-history__row", { hasText: "Fake conversation" })
    await expect(row).toHaveCount(1)
    await row.locator(".ai-session-history__resume").click()
    await expect.poll(() => fake.starts().length, { timeout: 30_000 }).toBe(2)
    const reopened = fake.starts()[1].runId!
    const today = await todayKey(page)
    await expect.poll(() => timerDates(vaultDir), { timeout: 20_000 }).toEqual([dayBefore, today])

    await release()
    await expect.poll(() => stopTimes(vaultDir, first.taskPath), { timeout: 30_000 }).toEqual([ended])
    await page.waitForTimeout(2_000)
    expect(await stopTimes(vaultDir, first.taskPath)).toEqual([ended])
    expect(await timerDates(vaultDir)).toEqual([today])
    expect((await runs(page)).find((candidate) => candidate.id === reopened)).toMatchObject({ taskPath: first.taskPath, status: "running" })
    await shootTaskList(page, testInfo, "reopened-after-its-terminal-died")

    await endCli(page, fake, reopened)
    await expect.poll(() => timerDates(vaultDir), { timeout: 20_000 }).toEqual([])
    expect(await closeShell(page, reopened)).toBe("succeeded")
  })

  test("A conversation started from the tree while TaskChute waits unloaded behind it runs as a task and ends with the AI", async ({ obsidian, home }, testInfo) => {
    test.setTimeout(240_000)
    const { page, vaultDir } = obsidian
    const fake = fakeClaude(testInfo, home!)
    quietShell(home!)
    await setUp(page, fake.cli)
    // The tree opens in TaskChute's tab group, in front of it.
    await openFromMenu(page, "tree")
    expect(await tabs(page)).toEqual({ sameGroup: true, active: "taskchute-goal-tree", taskChuteNotLoaded: [false] })

    // Obsidian opens again: it leaves the TaskChute tab behind the tree unloaded until it is shown.
    await openAgain(page, fake.cli)
    expect(await tabs(page)).toEqual({ sameGroup: true, active: "taskchute-goal-tree", taskChuteNotLoaded: [true] })
    await page.evaluate(() => {
      for (const leaf of window.app.workspace.getLeavesOfType("taskchute-goal-tree")) {
        ;(leaf as { view: { onGoalFeatureSettingsChanged(): void } }).view.onGoalFeatureSettingsChanged()
      }
    })

    await onTreeRow(page, "goal", "brainstorm")
    await expect.poll(() => fake.starts().length, { timeout: 30_000 }).toBe(1)
    const [run] = (await runs(page)).filter((candidate) => candidate.host !== "shell")
    expect(run).toMatchObject({ status: "running", taskId: fake.starts()[0].taskId })
    expect(fs.existsSync(path.join(vaultDir, run.taskPath)), "the task's note stays").toBe(true)
    await expect.poll(() => readRunningTaskPaths(vaultDir), { timeout: 20_000 }).toEqual([run.taskPath])
    await expect(page.locator(".notice", { hasText: "Could not start working on the goal with AI." })).toHaveCount(0)

    expect(await endCli(page, fake, run.id)).toMatchObject({ status: "running" })
    await expect.poll(() => completedTaskPaths(vaultDir), { timeout: 20_000 }).toContain(run.taskPath)
    expect(await readRunningTaskPaths(vaultDir)).toEqual([])
    // The stop ran in a TaskChute view of its own, in the background, which closes once the stop is done.
    await expect
      .poll(async () => (await tabs(page)).taskChuteNotLoaded, { message: "nothing loaded the TaskChute tab meanwhile", timeout: 10_000 })
      .toEqual([true])

    await openTaskChute(page)
    await expect.poll(() => rowState(taskRow(page, run.taskPath)), { timeout: 20_000 }).toBe("done")
    await page.screenshot({ path: testInfo.outputPath("task-list-started-while-taskchute-unloaded.png") })
    expect(await closeShell(page, run.id)).toBe("succeeded")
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

/** Holds the next TaskChute view the plugin opens in the background until the returned function is called. */
async function holdNextBackgroundView(page: Page): Promise<() => Promise<void>> {
  await page.evaluate((id) => {
    const { taskChuteViews: views } = window.app.plugins.plugins[id] as {
      taskChuteViews: { createBackgroundView(methods?: string[]): Promise<unknown> }
    }
    const open = views.createBackgroundView.bind(views)
    const released = new Promise<void>((resolve) => {
      Object.assign(window, { releaseBackgroundView: resolve })
    })
    views.createBackgroundView = async (methods) => {
      views.createBackgroundView = open
      await released
      return open(methods)
    }
  }, PLUGIN_ID)
  return () => page.evaluate(() => (window as unknown as { releaseBackgroundView(): void }).releaseBackgroundView())
}

/** The time of day as Obsidian writes it in the execution log. */
async function clockTime(page: Page, at: number): Promise<string> {
  return page.evaluate((ms) => new Date(ms).toTimeString().slice(0, 8), at)
}

/** When each finished run of the task stopped, from the execution logs. */
async function stopTimes(vaultDir: string, taskPath: string): Promise<string[]> {
  const dir = path.join(vaultDir, "TaskChute", "Logs")
  const times: string[] = []
  for (const name of fs.readdirSync(dir).filter((file) => /^\d{4}-\d{2}-tasks\.json$/.test(file))) {
    const { taskExecutions } = await readJsonFile<{
      taskExecutions?: Record<string, Array<{ taskPath?: string; stopTime?: string }>>
    }>(path.join(dir, name))
    for (const entry of Object.values(taskExecutions ?? {}).flat()) {
      if (entry.taskPath === taskPath) times.push(String(entry.stopTime))
    }
  }
  return times
}

/** The board dates of the timers in running-task.json. */
async function timerDates(vaultDir: string): Promise<string[]> {
  const file = path.join(vaultDir, "TaskChute", "Logs", "running-task.json")
  if (!fs.existsSync(file)) return []
  const parsed = await readJsonFile(file)
  return (Array.isArray(parsed) ? parsed : []).map((entry) => String((entry as { date?: unknown }).date))
}
