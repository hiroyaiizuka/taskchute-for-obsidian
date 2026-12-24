import fs from "node:fs"
import path from "node:path"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, TASK_FOLDER, enableAiTasks, openTaskChute, rowState, taskRow, todayKey } from "../../helpers/aiTask"
import { reply, writeFakeAgent } from "../../helpers/fakeAgent"
import { NoonClock } from "../../helpers/noonClock"
import { readJsonFile } from "../../helpers/readJsonFile"
import { createNotes } from "../../helpers/vault"

// The chat of the day before is ended for the AI of today, and the list is read
// again, slowly, at that very moment: LEV-706 together with 3.1.14.

const TASK = `${TASK_FOLDER}/Morning briefing.md`
const OUT = process.env.STACK_OUT ?? "."

interface Coordinator {
  reloadPromise: Promise<void> | null
  reloadTasksAndRestore(options?: unknown): Promise<void>
  executeReload(options: unknown): Promise<void>
  settled?(): Promise<void>
}
interface Seen { reloadsAfterEnding: number; waits: { underWay: boolean; ms: number | null }[]; ended: number }

for (const by of ["start time", "start button"] as const) {
  test(`by the ${by}`, async ({ obsidian, home }, info) => {
    test.setTimeout(150_000)
    const { page, vaultDir } = obsidian
    const clock = new NoonClock()
    await clock.set(page)
    const agent = writeFakeAgent(home!, { turns: [[reply("Three things today.")]] })
    await enableAiTasks(page, agent.cli)
    const firstDay = await todayKey(page)
    await createNotes(page, {
      [TASK]: ["---", "tags: [task]", "isRoutine: true", "routine_type: daily", "routine_interval: 1", "routine_enabled: true",
        `routine_start: "${firstDay}"`, ...(by === "start time" ? ['scheduled_time: "00:00"'] : []), "ai_task: true", "ai_task_host: claude",
        "---", "", "## Prompt", "", "Brief me.", ""].join("\n"),
    })
    await openTaskChute(page)
    const check = () => page.evaluate(() => window.dispatchEvent(new Event("focus")))
    const start = taskRow(page, TASK).locator(".play-stop-button")
    if (by === "start time") await check()
    else await start.click()
    await expect.poll(() => rowState(taskRow(page, TASK)), { timeout: 20_000 }).toBe("running")
    await expect.poll(() => agent.messages().length, { timeout: 20_000 }).toBe(1)
    // Until the reply is over.
    await expect.poll(() => page.evaluate((id) => {
      const { aiTaskManager: manager } = window.app.plugins.plugins[id] as { aiTaskManager: { getRuns(): { id: string }[]; getConversation(id: string): { phase: { kind: string } } | undefined } }
      return manager.getRuns().map((run) => manager.getConversation(run.id)?.phase.kind)
    }, PLUGIN_ID), { timeout: 20_000 }).toEqual(["idle"])

    await page.evaluate((id) => {
      const [{ view }] = (window.app as unknown as { workspace: { getLeavesOfType(type: string): { view: { taskReloadCoordinator: Coordinator } }[] } }).workspace.getLeavesOfType("taskchute-view")
      const proto = Object.getPrototypeOf(view.taskReloadCoordinator) as Coordinator
      const seen: Seen = { reloadsAfterEnding: 0, waits: [], ended: 0 }
      ;(window as unknown as { seen: Seen }).seen = seen
      const known = new Set<Coordinator>()
      const { executeReload, settled } = proto
      proto.executeReload = async function (this: Coordinator, options) {
        known.add(this)
        if (seen.ended > 0) {
          seen.reloadsAfterEnding += 1
          await new Promise((resolve) => window.setTimeout(resolve, 1_500))
        }
        return executeReload.call(this, options)
      }
      if (settled) proto.settled = async function (this: Coordinator) {
        const wait: Seen["waits"][number] = { underWay: this.reloadPromise !== null, ms: null }
        seen.waits.push(wait)
        const from = performance.now()
        await settled.call(this)
        wait.ms = Math.round(performance.now() - from)
      }
      const { aiTaskManager: manager } = window.app.plugins.plugins[id] as { aiTaskManager: { stopRun(id: string): unknown } }
      const stopRun = manager.stopRun.bind(manager)
      manager.stopRun = (runId) => {
        seen.ended += 1
        for (const one of known) void one.reloadTasksAndRestore({ runBoundaryCheck: true }).catch(() => undefined)
        return stopRun(runId)
      }
    }, PLUGIN_ID)

    await clock.set(page, { days: 1 })
    await page.locator(".taskchute-view-root .date-nav-arrow").last().click()
    await expect.poll(() => rowState(taskRow(page, TASK))).toBe("idle")
    if (by === "start time") await check()
    else await start.click()
    // The minute check of the scheduler would hide a start that was dropped.
    await page.waitForTimeout(20_000)

    const file = path.join(vaultDir, "TaskChute", "Logs", `${firstDay.slice(0, 7)}-tasks.json`)
    const logged = fs.existsSync(file) ? (await readJsonFile<{ taskExecutions?: Record<string, unknown[]> }>(file)).taskExecutions?.[firstDay]?.length ?? 0 : 0
    const timers = (await readJsonFile<{ date: string }[]>(path.join(vaultDir, "TaskChute", "Logs", "running-task.json"))).map(({ date }) => date)
    const now = {
      by, asked: agent.messages().length, row: await rowState(taskRow(page, TASK)), timers: timers.map((day) => (day === firstDay ? "day 1" : "day 2")), logged,
      ...(await page.evaluate(() => (window as unknown as { seen: Seen }).seen)),
    }
    fs.writeFileSync(path.join(OUT, `reload-${by.replace(" ", "-")}-${info.repeatEachIndex}.json`), JSON.stringify(now))
    console.log("STACK", JSON.stringify(now))
    // Otherwise nothing was tried.
    expect(now.ended).toBe(1)
    expect(now.reloadsAfterEnding).toBeGreaterThan(0)
    expect(now).toMatchObject({ asked: 2, row: "running", timers: ["day 2"], logged: 1 })
    expect(now.waits.length).toBeGreaterThan(0)
    expect(now.waits.some(({ underWay }) => underWay)).toBe(true)
    expect(now.waits.every(({ ms }) => ms !== null)).toBe(true)
  })
}
