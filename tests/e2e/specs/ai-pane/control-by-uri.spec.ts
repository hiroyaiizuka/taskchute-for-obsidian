import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, TASK_FOLDER, aiRuns, enableAiTasks, openTaskChute, rowState, taskRow, todayKey, writeFakeClaude } from "../../helpers/aiTask"
import { readJsonFile } from "../../helpers/readJsonFile"

// LEV-459: obsidian://taskchute lets another program start, stop and close an
// AI task and read its state. Each request is answered with a JSON file under
// the log folder, named after its requestId.
test.use({ isolatedHome: true })

const AI_TASK_ID = "tc-task-e2e-ai"
const AI_TASK = `${TASK_FOLDER}/AI daily review.md`
const HUMAN_TASK_ID = "tc-task-e2e-human"
const HUMAN_TASK = `${TASK_FOLDER}/Write report.md`

interface Answer {
  requestId: string
  op: string | null
  ok: boolean
  reason?: string
  task?: { taskId: string | null; path: string; name: string }
  runs: Array<{ runId: string; kind: string; status: string; taskId: string | null; taskPath: string | null; tabOpen: boolean }>
  timers?: Array<{ taskId: string | null; path: string; instanceId: string | null; startedAt: string | null }>
  candidates?: Array<{ taskId: string | null; path: string }>
}

type PathManagerWindow = {
  plugins: { plugins: Record<string, { pathManager: { getLogDataPath(): string } }> }
}

test.beforeEach(async ({ obsidian, home }) => {
  const obsidianHome = await obsidian.page.evaluate(() =>
    (window as unknown as { require(name: "os"): { homedir(): string } }).require("os").homedir(),
  )
  const real = (dir: string) => fs.realpathSync(dir)
  if (!home || real(obsidianHome) !== real(home) || real(obsidianHome) === real(os.homedir())) {
    throw new Error("Obsidian is not running in the test's own home folder; stopping before any request is sent")
  }
})

function taskNote(taskId: string, day: string, ai: boolean): string {
  return [
    "---",
    "tags:",
    "  - task",
    `taskId: ${taskId}`,
    `target_date: "${day}"`,
    ...(ai ? ["ai_task: true", "ai_task_host: claude"] : []),
    "---",
    "",
    ...(ai ? ["## Prompt", "", "Review the day.", ""] : []),
  ].join("\n")
}

async function createTasks(page: Page): Promise<void> {
  const today = await todayKey(page)
  const notes: Array<[string, string]> = [
    [AI_TASK, taskNote(AI_TASK_ID, today, true)],
    [HUMAN_TASK, taskNote(HUMAN_TASK_ID, today, false)],
  ]
  await page.evaluate(
    async ([folder, files]) => {
      const vault = window.app.vault as unknown as {
        getAbstractFileByPath(path: string): unknown
        createFolder(path: string): Promise<unknown>
        create(path: string, data: string): Promise<unknown>
      }
      if (!vault.getAbstractFileByPath(folder)) await vault.createFolder(folder).catch(() => undefined)
      for (const [file, data] of files) await vault.create(file, data)
    },
    [TASK_FOLDER, notes] as const,
  )
  await page.waitForFunction(
    (paths) =>
      paths.every((p) => {
        const app = window.app as unknown as {
          metadataCache: { getCache(path: string): { frontmatter?: unknown } | null }
        }
        return !!app.metadataCache.getCache(p)?.frontmatter
      }),
    [AI_TASK, HUMAN_TASK],
  )
}

async function logFolder(page: Page): Promise<string> {
  await page.waitForFunction(() => window.app.workspace.layoutReady)
  return page.evaluate((id) => (window.app as unknown as PathManagerWindow).plugins.plugins[id].pathManager.getLogDataPath(), PLUGIN_ID)
}

function taskchuteUri(vault: string, params: Record<string, string>): string {
  const query = Object.entries({ vault, ...params })
    .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`)
    .join("&")
  return `obsidian://taskchute?${query}`
}

/**
 * Hands an obsidian:// URI to this Obsidian as Obsidian's own URI handler
 * does: the host becomes `action`, `vault` picks the window and is dropped,
 * and the rest of the query is passed on. Handing it to the OS instead (open,
 * shell.openExternal) could reach the person's own Obsidian and vault.
 */
async function sendUri(page: Page, uri: string): Promise<void> {
  const match = uri.match(/^obsidian:\/\/([^?]*)\??(.*)$/)
  if (!match) throw new Error(`not an obsidian:// URI: ${uri}`)
  const params: Record<string, string> = {}
  for (const pair of match[2].split("&")) {
    if (!pair) continue
    const at = pair.indexOf("=")
    params[decodeURIComponent(at < 0 ? pair : pair.slice(0, at))] = at < 0 ? "true" : decodeURIComponent(pair.slice(at + 1))
  }
  params.action = match[1].replace(/\/+$/, "")
  expect(params.vault, "the URI names this test's vault").toBe(await page.evaluate(() => window.app.vault.getName()))
  delete params.vault
  await page.evaluate((p) => (window as unknown as { OBS_ACT(params: Record<string, string>): void }).OBS_ACT(p), params)
}

let sequence = 0

function answerFile(vaultDir: string, folder: string, requestId: string): string {
  return path.join(vaultDir, folder, "ai-requests", `${requestId}.json`)
}

async function request(page: Page, vaultDir: string, params: Record<string, string>): Promise<Answer> {
  sequence += 1
  const requestId = `e2e-${params.op ?? "none"}-${sequence}`
  const vault = await page.evaluate(() => window.app.vault.getName())
  await sendUri(page, taskchuteUri(vault, { ...params, requestId }))
  const file = answerFile(vaultDir, await logFolder(page), requestId)
  await expect.poll(() => fs.existsSync(file), { timeout: 30_000, message: `answer to ${requestId}` }).toBe(true)
  const answer = JSON.parse(fs.readFileSync(file, "utf8")) as Answer
  expect(answer.requestId).toBe(requestId)
  return answer
}

async function timerPaths(page: Page, vaultDir: string): Promise<string[]> {
  const file = path.join(vaultDir, await logFolder(page), "running-task.json")
  if (!fs.existsSync(file)) return []
  const parsed = await readJsonFile(file)
  return (Array.isArray(parsed) ? parsed : [])
    .map((entry) => (entry as { taskPath?: unknown }).taskPath)
    .filter((p): p is string => typeof p === "string")
}

async function taskChuteViewCount(page: Page): Promise<number> {
  return page.evaluate(() => window.app.workspace.getLeavesOfType("taskchute-view").length)
}

test("with no TaskChute view open, a request starts an AI task, stops its AI, then its timer", async ({ obsidian }, testInfo) => {
  const { page, vaultDir } = obsidian
  await enableAiTasks(page, writeFakeClaude(testInfo.outputPath("bin"), "runs-until-killed"))
  await createTasks(page)
  expect(await taskChuteViewCount(page)).toBe(0)
  expect(await logFolder(page)).toBe("TaskChute/Logs")

  const started = await request(page, vaultDir, { op: "start-ai", taskId: AI_TASK_ID })
  expect(started).toMatchObject({ op: "start-ai", ok: true, task: { taskId: AI_TASK_ID, path: AI_TASK, name: "AI daily review" } })
  expect(started.reason).toBeUndefined()
  expect(started.runs).toHaveLength(1)
  expect(started.runs[0]).toMatchObject({ kind: "task", taskId: AI_TASK_ID, taskPath: AI_TASK })
  await expect.poll(() => aiRuns(page)).toEqual([{ taskPath: AI_TASK, status: "running" }])
  await expect.poll(() => timerPaths(page, vaultDir)).toEqual([AI_TASK])
  expect(await taskChuteViewCount(page), "the view it borrowed is gone").toBe(0)

  const again = await request(page, vaultDir, { op: "start-ai", taskId: AI_TASK_ID })
  expect(again).toMatchObject({ ok: true, reason: "already_running" })
  expect(again.runs.map((run) => run.runId)).toEqual([started.runs[0].runId])
  expect(await aiRuns(page)).toHaveLength(1)

  expect(await request(page, vaultDir, { op: "start-ai", taskId: HUMAN_TASK_ID })).toMatchObject({ ok: false, reason: "not_ai_task" })
  expect(await request(page, vaultDir, { op: "start-ai", taskId: "tc-task-missing" })).toMatchObject({ ok: false, reason: "task_not_found" })

  const status = await request(page, vaultDir, { op: "ai-status" })
  expect(status).toMatchObject({ ok: true, timers: [{ taskId: AI_TASK_ID, path: AI_TASK }] })
  expect(status.runs.map((run) => [run.runId, run.status])).toEqual([[started.runs[0].runId, "running"]])

  const aiStopped = await request(page, vaultDir, { op: "stop-ai", taskId: AI_TASK_ID })
  expect(aiStopped).toMatchObject({ ok: true, task: { taskId: AI_TASK_ID } })
  await expect.poll(() => aiRuns(page)).toEqual([{ taskPath: AI_TASK, status: "stopped" }])
  expect(await timerPaths(page, vaultDir), "stop-ai leaves the timer running").toEqual([AI_TASK])

  const timerStopped = await request(page, vaultDir, { op: "stop-timer" })
  expect(timerStopped).toMatchObject({ ok: true, task: { taskId: AI_TASK_ID, path: AI_TASK }, timers: [{ taskId: AI_TASK_ID, path: AI_TASK }] })
  expect(timerStopped.reason).toBeUndefined()
  expect(await timerPaths(page, vaultDir)).toEqual([])
  expect(await request(page, vaultDir, { op: "stop-timer" })).toMatchObject({ ok: true, reason: "not_running", runs: [], timers: [] })
  expect(await taskChuteViewCount(page)).toBe(0)
})

test("stop-run-timer refuses a different start, and stops the run and row it names", async ({ obsidian }, testInfo) => {
  const { page, vaultDir } = obsidian
  await enableAiTasks(page, writeFakeClaude(testInfo.outputPath("bin"), "runs-until-killed"))
  await createTasks(page)
  await openTaskChute(page)
  const started = await request(page, vaultDir, { op: "start-ai", taskId: AI_TASK_ID })
  const runId = started.runs[0].runId
  await expect.poll(() => rowState(taskRow(page, AI_TASK))).toBe("running")
  const status = await request(page, vaultDir, { op: "ai-status", taskId: AI_TASK_ID })
  const timer = status.timers?.[0]
  if (!timer?.instanceId || !timer.startedAt) throw new Error("ai-status did not name the timer")
  const stop = { op: "stop-run-timer", taskId: AI_TASK_ID, runId, instanceId: timer.instanceId, timerStartedAt: timer.startedAt }

  const oneOff = new Date(Date.parse(timer.startedAt) + 1).toISOString()
  expect(await request(page, vaultDir, { ...stop, timerStartedAt: oneOff })).toMatchObject({ ok: false, reason: "run_replaced", runs: [] })
  expect(await aiRuns(page)).toEqual([{ taskPath: AI_TASK, status: "running" }])
  expect(await timerPaths(page, vaultDir)).toEqual([AI_TASK])
  expect(await rowState(taskRow(page, AI_TASK))).toBe("running")

  expect(await request(page, vaultDir, stop)).toMatchObject({ op: "stop-run-timer", ok: true, runs: [{ runId }], timers: [timer] })
  await expect.poll(() => aiRuns(page)).toEqual([{ taskPath: AI_TASK, status: "stopped" }])
  await expect.poll(() => rowState(taskRow(page, AI_TASK))).toBe("done")
  expect(await timerPaths(page, vaultDir)).toEqual([])
})

test("stop-timer with the runId of an ended run leaves the run started after it on the same note", async ({ obsidian }, testInfo) => {
  const { page, vaultDir } = obsidian
  await enableAiTasks(page, writeFakeClaude(testInfo.outputPath("bin"), "runs-until-killed"))
  await createTasks(page)
  await openTaskChute(page)
  const first = await request(page, vaultDir, { op: "start-ai", taskId: AI_TASK_ID })
  const ended = { op: "stop-timer", taskId: AI_TASK_ID, runId: first.runs[0].runId }
  expect(await request(page, vaultDir, ended)).toMatchObject({ ok: true, runs: [{ runId: ended.runId }] })
  await expect.poll(() => aiRuns(page)).toEqual([{ taskPath: AI_TASK, status: "stopped" }])

  const second = await request(page, vaultDir, { op: "start-ai", taskId: AI_TASK_ID })
  expect(second).toMatchObject({ ok: true, runs: [{ taskPath: AI_TASK }] })
  expect(second.reason).toBeUndefined()
  const runId = second.runs[0].runId
  expect(runId).not.toBe(ended.runId)
  const running = async () => (await request(page, vaultDir, { op: "ai-status", taskId: AI_TASK_ID })).timers
  const timers = await running()
  expect(timers).toHaveLength(1)

  expect(await request(page, vaultDir, ended)).toMatchObject({ ok: false, reason: "run_replaced", runs: [] })
  expect(await running()).toEqual(timers)
  expect(await aiRuns(page)).toEqual([{ taskPath: AI_TASK, status: "stopped" }, { taskPath: AI_TASK, status: "running" }])

  expect(await request(page, vaultDir, { ...ended, runId })).toMatchObject({ ok: true, runs: [{ runId }], timers })
  await expect.poll(() => timerPaths(page, vaultDir)).toEqual([])
  await expect.poll(() => aiRuns(page)).toEqual([{ taskPath: AI_TASK, status: "stopped" }, { taskPath: AI_TASK, status: "stopped" }])
})

test("a request is refused when it names no known op, and is not answered without a valid requestId", async ({ obsidian }, testInfo) => {
  const { page, vaultDir } = obsidian
  await enableAiTasks(page, writeFakeClaude(testInfo.outputPath("bin"), "runs-until-killed"))
  const vault = await page.evaluate(() => window.app.vault.getName())

  expect(await request(page, vaultDir, { op: "launch-rocket" })).toMatchObject({ op: "launch-rocket", ok: false, reason: "unknown_op", runs: [] })
  expect(await request(page, vaultDir, { op: "stop-ai" })).toMatchObject({ ok: false, reason: "invalid_params" })

  await sendUri(page, taskchuteUri(vault, { op: "ai-status", requestId: "../escape" }))
  // Requests are handled one at a time, so once a later one is answered the bad one is done.
  await request(page, vaultDir, { op: "ai-status" })
  const folder = path.join(vaultDir, await logFolder(page), "ai-requests")
  expect(fs.readdirSync(folder).filter((name) => name.includes("escape"))).toEqual([])
  expect(fs.existsSync(path.join(vaultDir, await logFolder(page), "escape.json"))).toBe(false)
})

test("close-ai-tabs closes finished task tabs, and a goal session's tab only with scope=all", async ({ obsidian, home }, testInfo) => {
  const { page, vaultDir } = obsidian
  // A quiet login shell, so `exit` reaches a prompt and not a first-run wizard.
  fs.writeFileSync(path.join(home!, ".zshrc"), "PROMPT='e2e$ '\n")
  fs.writeFileSync(path.join(home!, ".bashrc"), "PS1='e2e$ '\n")
  fs.writeFileSync(path.join(home!, ".bash_profile"), "PS1='e2e$ '\n")
  await enableAiTasks(page, writeFakeClaude(testInfo.outputPath("bin"), "finishes-on-its-own"))
  await createTasks(page)
  await openTaskChute(page)

  const started = await request(page, vaultDir, { op: "start-ai", taskId: AI_TASK_ID })
  expect(started.ok).toBe(true)
  const taskRunId = started.runs[0].runId
  await expect.poll(() => rowState(taskRow(page, AI_TASK))).toBe("running")
  expect(await request(page, vaultDir, { op: "close-ai-tabs", runId: taskRunId })).toMatchObject({ ok: false, reason: "run_active" })

  const sessionRunId = await page.evaluate((id) => {
    const plugin = window.app.plugins.plugins[id] as { aiTaskManager: { startShellSession(options: { name: string }): { id: string } } }
    return plugin.aiTaskManager.startShellSession({ name: "Goal session" }).id
  }, PLUGIN_ID)
  await expect(page.locator(`.ai-run-pane__run[data-run-id="${sessionRunId}"]`)).toBeVisible()
  await expect(page.locator(`.ai-run-pane__run[data-run-id="${taskRunId}"]`)).toBeVisible()

  await expect.poll(() => aiRuns(page), { timeout: 30_000 }).toEqual([{ taskPath: AI_TASK, status: "succeeded" }])
  await page.evaluate(
    ([id, run]) => {
      const plugin = window.app.plugins.plugins[id] as { aiTaskManager: { sendTerminalInput(runId: string, data: string): void } }
      plugin.aiTaskManager.sendTerminalInput(run, "exit\r")
    },
    [PLUGIN_ID, sessionRunId] as const,
  )
  const sessionStatus = () =>
    page.evaluate(
      ([id, run]) => (window.app.plugins.plugins[id] as { aiTaskManager: { getRun(runId: string): { status: string } | undefined } }).aiTaskManager.getRun(run)?.status ?? "gone",
      [PLUGIN_ID, sessionRunId] as const,
    )
  await expect.poll(sessionStatus, { timeout: 30_000 }).not.toMatch(/^(starting|running|stopping)$/)

  const byDefault = await request(page, vaultDir, { op: "close-ai-tabs" })
  expect(byDefault).toMatchObject({ ok: true })
  expect(byDefault.runs.map((run) => [run.runId, run.kind, run.status, run.tabOpen])).toEqual([[taskRunId, "task", "succeeded", false]])
  await expect(page.locator(`[data-run-id="${taskRunId}"]`)).toHaveCount(0)
  await expect(page.locator(`.ai-run-pane__run[data-run-id="${sessionRunId}"]`)).toBeVisible()

  const all = await request(page, vaultDir, { op: "close-ai-tabs", scope: "all" })
  expect(all.runs.map((run) => [run.runId, run.kind, run.tabOpen])).toEqual([[sessionRunId, "session", false]])
  await expect(page.locator(`[data-run-id="${sessionRunId}"]`)).toHaveCount(0)
  expect(await request(page, vaultDir, { op: "close-ai-tabs", scope: "all" })).toMatchObject({ ok: true, runs: [] })
})

test.describe("a vault an older version made, without a Pro license", () => {
  test.use({
    seedVault: {
      [AI_TASK]: taskNote(AI_TASK_ID, "2026-01-01", true),
      "TaskChute/Log": null,
    },
  })

  test("answers in its Log folder that AI tasks need Pro, and starts nothing", async ({ obsidian }) => {
    const { page, vaultDir } = obsidian
    expect(await logFolder(page)).toBe("TaskChute/Log")

    const answer = await request(page, vaultDir, { op: "start-ai", taskId: AI_TASK_ID })
    expect(answer).toMatchObject({ op: "start-ai", ok: false, reason: "unlicensed", runs: [] })
    expect(fs.existsSync(answerFile(vaultDir, "TaskChute/Log", answer.requestId))).toBe(true)
    expect(fs.existsSync(path.join(vaultDir, "TaskChute", "Logs"))).toBe(false)
    expect(await aiRuns(page)).toEqual([])
    expect(await timerPaths(page, vaultDir)).toEqual([])
  })
})
