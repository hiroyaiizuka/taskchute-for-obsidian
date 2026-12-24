import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { TASK_FOLDER, aiRuns, enableAiTasks, openTaskChute, rowState, taskRow, todayKey } from "../../helpers/aiTask"

// Measures, and judges nothing: a person's task starts an AI task, then the person stops their task.
// Writes what the rows showed, what the view did, and what the files hold, before and after the view is reopened.

const GAP = Number(process.env.PROBE_GAP)
const OUT = process.env.PROBE_OUT!
const HUMAN = `${TASK_FOLDER}/Stand-up.md`
const AI = `${TASK_FOLDER}/Summarise notes.md`

async function fakeCli(dir: string, home: string | undefined): Promise<string> {
  const newer = path.join(path.dirname(test.info().file), "../../helpers/fakeAgent.ts")
  if (fs.existsSync(newer)) {
    const { writeFakeAgent } = (await import("../../helpers/fakeAgent" as string)) as {
      writeFakeAgent(home: string, options?: object): { cli: string }
    }
    return writeFakeAgent(home!).cli
  }
  const { writeFakeClaude } = (await import("../../helpers/aiTask" as string)) as {
    writeFakeClaude(dir: string, how: string): string
  }
  return writeFakeClaude(dir, "runs-until-killed")
}

async function trace(page: Page): Promise<void> {
  await page.evaluate(
    ([human, ai]) => {
      type Fn = (...args: unknown[]) => unknown
      const w = window as unknown as { __trace: unknown[] }
      w.__trace = []
      const now = () => Math.round(performance.now())
      let view: Record<string, unknown> | undefined
      window.app.workspace.iterateAllLeaves((leaf) => {
        const v = leaf.view as unknown as Record<string, unknown>
        if (Array.isArray(v.taskInstances)) view = v
      })
      if (!view) throw new Error("no view")
      const list = () =>
        (view!.taskInstances as { task: { path?: string }; state: string; instanceId: string }[]).map(
          (i) => `${i.task.path === human ? "human" : i.task.path === ai ? "ai" : "other"}:${i.state}:${i.instanceId.slice(-6)}`,
        )
      const wrap = (owner: unknown, name: string) => {
        const target = owner as Record<string, Fn> | undefined
        if (typeof target?.[name] !== "function") return
        const original = target[name]
        target[name] = function (this: unknown, ...args: unknown[]) {
          w.__trace.push([now(), `> ${name}`, list()])
          const end = () => w.__trace.push([now(), `< ${name}`, list()])
          const result = original.apply(this, args)
          if (result instanceof Promise) void result.then(end, end)
          else end()
          return result
        }
      }
      wrap(view, "loadTasks")
      wrap(view, "restoreRunningTaskState")
      wrap(view, "startInstance")
      wrap(view, "stopInstance")
      wrap(view, "renderTaskList")
      wrap(view.taskReloadCoordinator, "reloadTasksAndRestore")
      wrap(view.taskExecutionService, "startInstance")
      wrap(view.taskExecutionService, "stopInstance")
      wrap(view.executionLogService, "saveTaskLog")
      wrap(view.runningTasksService, "save")
      wrap(view.runningTasksService, "deleteByInstanceOrPath")
      wrap(view.runningTasksService, "restoreForDate")
      document.addEventListener("click", (e) => w.__trace.push([now(), "click", (e.target as HTMLElement).className]), true)
      let last = ""
      window.setInterval(() => {
        const rows = [...document.querySelectorAll(".taskchute-view-root .task-item")].map((row) => {
          const p = row.getAttribute("data-task-path")
          const state = row.classList.contains("completed")
            ? "done"
            : row.querySelector(".play-stop-button")?.classList.contains("stop") ? "running" : "idle"
          return `${p === human ? "human" : p === ai ? "ai" : p}:${state}`
        })
        const text = rows.join(" ")
        if (text !== last) w.__trace.push([now(), "ROWS", rows])
        last = text
      }, 20)
    },
    [HUMAN, AI] as const,
  )
}

/** Saves take 200 ms, as on a slow disk, and the list reloads `after` ms into the stop, as it does after a change on disk. */
async function forceOverlap(page: Page, after: number): Promise<void> {
  // Let what the start set off settle: only the reload below meets the stop.
  await page.waitForTimeout(3_000)
  await page.evaluate((ms) => {
    type Fn = (...args: unknown[]) => Promise<unknown>
    const adapter = window.app.vault.adapter as unknown as Record<string, Fn>
    for (const name of ["write", "process", "append"]) {
      const original = adapter[name]
      adapter[name] = async function (this: unknown, ...args: unknown[]) {
        if (String(args[0]).includes("/Logs/")) await new Promise((resolve) => window.setTimeout(resolve, 200))
        return original.apply(this, args)
      }
    }
    let view: { reloadTasksAndRestore(options: object): Promise<void> } | undefined
    window.app.workspace.iterateAllLeaves((leaf) => {
      if (Array.isArray((leaf.view as unknown as { taskInstances?: unknown }).taskInstances)) view = leaf.view as never
    })
    document.addEventListener(
      "click",
      () => window.setTimeout(() => void view!.reloadTasksAndRestore({ runBoundaryCheck: false, clearDayStateCache: "none" }), ms),
      { capture: true, once: true },
    )
  }, after)
}

/** Every file of the plugin's log folder that speaks of either task, whole. */
function files(vault: string): Record<string, string> {
  const root = path.join(vault, "TaskChute")
  const found: Record<string, string> = {}
  for (const entry of fs.readdirSync(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !/\.jsonl?$/.test(entry.name)) continue
    const file = path.join(entry.parentPath, entry.name)
    found[path.relative(root, file)] = fs.readFileSync(file, "utf8").slice(0, 20_000)
  }
  return found
}

test("stop the human task", async ({ obsidian, home }, testInfo) => {
  test.setTimeout(120_000)
  const { page } = obsidian
  await enableAiTasks(page, await fakeCli(testInfo.outputPath("bin"), home))
  const today = await todayKey(page)
  const [y, m, d] = today.split("-").map(Number)
  const next = new Date(y, m - 1, d + 1)
  const pad = (n: number) => String(n).padStart(2, "0")
  const tomorrow = `${next.getFullYear()}-${pad(next.getMonth() + 1)}-${pad(next.getDate())}`
  const human = `---\ntags:\n  - task\ntarget_date: "${today}"\ntask_actions:\n  - type: run_ai_task\n    taskId: tc-task-e2e-action-ai\n---\n`
  const ai = `---\ntags:\n  - task\ntaskId: tc-task-e2e-action-ai\ntarget_date: "${tomorrow}"\nai_task: true\nai_task_host: claude\n---\n\n## Prompt\n\nSummarise the meeting notes.\n`
  await page.evaluate(
    async ([folder, list]) => {
      const { vault } = window.app
      if (!vault.getAbstractFileByPath(folder)) await vault.createFolder(folder).catch(() => undefined)
      for (const [p, text] of list) await vault.create(p, text)
    },
    [TASK_FOLDER, [[HUMAN, human], [AI, ai]]] as const,
  )
  await page.waitForFunction(
    (paths) =>
      paths.every((p) => {
        const file = window.app.vault.getAbstractFileByPath(p)
        return !!file && !!window.app.metadataCache.getFileCache(file as never)?.frontmatter
      }),
    [HUMAN, AI],
  )
  await openTaskChute(page)
  const humanRow = taskRow(page, HUMAN)
  const aiRow = taskRow(page, AI)
  await expect(humanRow).toBeVisible()
  await trace(page)

  const started = Date.now()
  await humanRow.locator(".play-stop-button").click()
  await expect.poll(() => rowState(humanRow)).toBe("running")
  await expect.poll(() => rowState(aiRow)).toBe("running")
  await expect.poll(async () => (await aiRuns(page)).length).toBe(1)
  await expect
    .poll(() => fs.readFileSync(path.join(obsidian.vaultDir, AI), "utf8").includes(`target_date: "${today}"`) ||
      fs.readFileSync(path.join(obsidian.vaultDir, AI), "utf8").includes(`target_date: ${today}`))
    .toBe(true)
  const rest = GAP - (Date.now() - started)
  if (rest > 0) await page.waitForTimeout(rest)
  if (process.env.PROBE_FORCE) await forceOverlap(page, testInfo.repeatEachIndex * 50)
  const stopped = Date.now()
  await humanRow.locator(".play-stop-button").click()
  await page.waitForTimeout(10_000)

  const shown = { human: await rowState(humanRow), ai: await rowState(aiRow) }
  const bad = shown.human !== "done" || shown.ai !== "running"
  const before = files(obsidian.vaultDir)
  const name = `${process.env.PROBE_NAME}-${testInfo.repeatEachIndex}`
  if (bad) await page.screenshot({ path: path.join(OUT, `${name}.png`) })
  const steps = await page.evaluate(() => (window as unknown as { __trace: unknown[] }).__trace)
  const runs = await aiRuns(page)
  // Close the tab and open it again, as a person would.
  await page.evaluate(() => {
    window.app.workspace.iterateAllLeaves((leaf) => {
      if (Array.isArray((leaf.view as unknown as { taskInstances?: unknown }).taskInstances)) leaf.detach()
    })
  })
  await page.locator(".taskchute-view-root").waitFor({ state: "detached" })
  await openTaskChute(page)
  await expect(taskRow(page, HUMAN)).toBeVisible()
  await page.waitForTimeout(3_000)
  const reopened = { human: await rowState(taskRow(page, HUMAN)), ai: await rowState(taskRow(page, AI)) }
  fs.mkdirSync(OUT, { recursive: true })
  fs.writeFileSync(
    path.join(OUT, `${name}.json`),
    JSON.stringify({ gapAsked: GAP, gap: stopped - started, shown, reopened, runs, files: before, filesReopened: bad ? files(obsidian.vaultDir) : undefined, steps }, null, 1),
  )
  console.log("PROBE", name, `gap=${stopped - started}`, JSON.stringify(shown), JSON.stringify(reopened))
})
