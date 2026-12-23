import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import type { Locator, Page, TestInfo } from "@playwright/test"
import { expect, test } from "../../fixtures"
import {
  PLUGIN_ID,
  aiRuns,
  completedTaskPaths,
  createLinkedPair,
  enableAiTasks,
  openTaskChute,
  readRunningTaskPaths,
  todayKey,
  writeFakeClaude,
} from "../../helpers/aiTask"

// LEV-665 i4. What is left when a row is deleted while the linked AI gets
// ready to start, and how long getting ready takes. Judges nothing about the
// product: every value is a `B1|side|scene|step|what|value` line, so builds
// with and without the fix both run to the end. The `claude` is a stand-in, so
// the times are those of this runner, not of a user's machine.

const SIDE = process.env.B1_SIDE ?? "unknown"
const ROUNDS = 12
const SHELL_SLEEP_SECONDS = 6
const ROWS = ".taskchute-view-root .task-item[data-instance-id]"

test.describe.configure({ timeout: 240_000 })

interface Row {
  id: string
  path: string
  state: "idle" | "running" | "done"
}

const print = (scene: string, step: string, what: string, value: string) =>
  console.log(`B1|${SIDE}|${scene}|${step}|${what}|${value}`)

async function readRows(page: Page): Promise<Row[]> {
  return page.locator(ROWS).evaluateAll((items) =>
    items.map((item) => {
      const running = item.querySelector(".play-stop-button")?.classList.contains("stop")
      return {
        id: item.getAttribute("data-instance-id") ?? "",
        path: item.getAttribute("data-task-path") ?? "",
        state: item.classList.contains("completed") ? ("done" as const) : running ? ("running" as const) : ("idle" as const),
      }
    }),
  )
}

async function rowOf(page: Page, taskPath: string, state: Row["state"]): Promise<Locator> {
  const find = async () => (await readRows(page)).find((row) => row.path === taskPath && row.state === state)?.id
  await expect.poll(find, { timeout: 30_000 }).toBeTruthy()
  return page.locator(`.taskchute-view-root .task-item[data-instance-id="${await find()}"]`)
}

async function chooseInMenu(page: Page, row: Locator, label: string): Promise<void> {
  await row.locator(".settings-task-button").click()
  await page.locator(".task-settings-tooltip .tooltip-item", { hasText: label }).click()
}

class Scene {
  private shots = 0

  constructor(
    readonly name: string,
    readonly page: Page,
    readonly vaultDir: string,
    readonly humanPath: string,
    readonly aiPath: string,
    private readonly testInfo: TestInfo,
  ) {}

  private async read() {
    const { page, vaultDir } = this
    const short = (p: string) => (p === this.humanPath ? "human" : p === this.aiPath ? "AI" : p)
    return {
      rows: (await readRows(page)).map((row) => `${short(row.path)}=${row.state}`).sort().join(" ") || "none",
      records: (await completedTaskPaths(vaultDir)).map(short).sort().join(" ") || "none",
      "running-task.json": (await readRunningTaskPaths(vaultDir)).map(short).sort().join(" ") || "none",
      "AI runs": (await aiRuns(page)).map((run) => run.status).join(" ") || "none",
      "AI Runs pane": (await page.locator(".ai-run-pane__run-name").allTextContents()).join(" / ") || "none",
      "human note": fs.existsSync(path.join(vaultDir, this.humanPath)) ? "exists" : "GONE",
    }
  }

  /** Prints once everything has stayed the same for three seconds. */
  async say(step: string): Promise<void> {
    let last = JSON.stringify(await this.read())
    let since = Date.now()
    const deadline = Date.now() + 30_000
    while (Date.now() - since < 3_000 && Date.now() < deadline) {
      await this.page.waitForTimeout(250)
      const now = JSON.stringify(await this.read())
      if (now !== last) since = Date.now()
      last = now
    }
    for (const [what, value] of Object.entries(JSON.parse(last) as Record<string, string>)) print(this.name, step, what, value)
    await this.shot(step)
  }

  async shot(step: string): Promise<void> {
    this.shots += 1
    await this.page.screenshot({ path: this.testInfo.outputPath(`${this.shots}-${step.replace(/[^a-z0-9]+/gi, "-")}.png`) })
  }
}

/** Times every start: the click on ▶, the preparation, and the run it ends in. */
async function watchStarts(page: Page): Promise<void> {
  await page.evaluate((id) => {
    interface Manager { getRuns(): Array<{ id: string }>; prepareRun(...args: unknown[]): Promise<unknown> }
    const { aiTaskManager: manager } = window.app.plugins.plugins[id] as { aiTaskManager: Manager }
    const known = new Set<string>()
    const times = { click: 0, prepare: 0, ready: 0, run: 0 }
    ;(window as unknown as { b1Times: typeof times }).b1Times = times
    document.addEventListener("click", (event) => {
      if (!(event.target instanceof Element) || !event.target.closest(".play-stop-button")) return
      for (const run of manager.getRuns()) known.add(run.id)
      Object.assign(times, { click: performance.now(), prepare: 0, ready: 0, run: 0 })
    }, true)
    const prepareRun = manager.prepareRun.bind(manager)
    manager.prepareRun = async (...args) => {
      times.prepare = performance.now()
      try {
        return await prepareRun(...args)
      } finally {
        times.ready = performance.now()
      }
    }
    window.setInterval(() => {
      if (times.run === 0 && manager.getRuns().some((run) => !known.has(run.id))) times.run = performance.now()
    }, 4)
  }, PLUGIN_ID)
}

const readTimes = (page: Page) =>
  page.evaluate(() => (window as unknown as { b1Times: { click: number; prepare: number; ready: number; run: number } }).b1Times)

async function begin(name: string, obsidian: { page: Page; vaultDir: string }, testInfo: TestInfo): Promise<Scene> {
  const { page, vaultDir } = obsidian
  await enableAiTasks(page, writeFakeClaude(testInfo.outputPath("bin"), "runs-until-killed"))
  const { humanPath, aiPath } = await createLinkedPair(page)
  await openTaskChute(page)
  await rowOf(page, humanPath, "idle")
  await rowOf(page, aiPath, "idle")
  await watchStarts(page)
  return new Scene(name, page, vaultDir, humanPath, aiPath, testInfo)
}

test.describe("how long the AI gets ready", () => {
  test("from the click to the run", async ({ obsidian }, testInfo) => {
    const s = await begin("time", obsidian, testInfo)
    const { page, humanPath, aiPath } = s
    print(s.name, "0", "runner", `${process.platform} ${os.cpus().length} CPUs, SHELL=${process.env.SHELL ?? "unset"}`)
    const preparing: number[] = []
    const all: number[] = []
    for (let round = 1; round <= ROUNDS; round += 1) {
      if (round > 1) {
        await chooseInMenu(page, page.locator(`.taskchute-view-root .task-item.completed[data-task-path="${humanPath}"]`).first(), "Duplicate task")
      }
      await (await rowOf(page, humanPath, "idle")).locator(".play-stop-button").click()
      await rowOf(page, aiPath, "running")
      await expect.poll(async () => (await readTimes(page)).run, { timeout: 30_000 }).toBeGreaterThan(0)
      const { click, prepare, ready, run } = await readTimes(page)
      preparing.push(ready - prepare)
      all.push(run - click)
      print(s.name, String(round), "ms", `click to prepare ${(prepare - click).toFixed(0)}, prepare ${(ready - prepare).toFixed(0)}, click to run ${(run - click).toFixed(0)}`)
      await (await rowOf(page, humanPath, "running")).locator(".play-stop-button").click()
      await expect.poll(async () => (await readRows(page)).filter((row) => row.state === "running").length, { timeout: 30_000 }).toBe(0)
      await expect.poll(async () => (await aiRuns(page)).filter((r) => r.status === "running" || r.status === "stopping").length, { timeout: 30_000 }).toBe(0)
    }
    const sum = (values: number[]) => {
      const sorted = [...values].sort((a, b) => a - b)
      const middle = sorted.length / 2
      return `median ${((sorted[middle - 1] + sorted[middle]) / 2).toFixed(0)}, max ${sorted[sorted.length - 1].toFixed(0)} (n=${sorted.length})`
    }
    print(s.name, "all", "prepare ms", sum(preparing))
    print(s.name, "all", "click to run ms", sum(all))
    print(s.name, "end", "reached", "yes")
  })
})

test.describe("a row is deleted while the AI gets ready", () => {
  // Getting ready is made longer the way a user's own shell can: its startup
  // file sleeps. The plugin asks the login shell for PATH at every start.
  test.use({
    home: async ({ isolatedHome }, use, testInfo) => {
      expect(isolatedHome).toBe(true)
      const dir = testInfo.outputPath("home")
      fs.mkdirSync(dir, { recursive: true })
      for (const file of [".bash_profile", ".zshrc"]) fs.writeFileSync(path.join(dir, file), `sleep ${SHELL_SLEEP_SECONDS}\n`)
      await use(dir)
    },
  })

  const scenes = [
    { name: "AI row deleted", copied: false, act: "Delete task" },
    { name: "human copy deleted", copied: true, act: "Delete task" },
    { name: "AI row moved to tomorrow", copied: false, act: "Move task" },
  ]
  for (const { name, copied, act } of scenes) {
    test(name, async ({ obsidian }, testInfo) => {
      const s = await begin(name, obsidian, testInfo)
      const { page, humanPath, aiPath } = s
      print(name, "0", "made longer", `sleep ${SHELL_SLEEP_SECONDS} in the shell's startup file`)
      if (copied) await chooseInMenu(page, await rowOf(page, humanPath, "idle"), "Duplicate task")
      await s.say("1 before")

      await (await rowOf(page, humanPath, "idle")).locator(".play-stop-button").click()
      await rowOf(page, humanPath, "running")
      const row = await rowOf(page, copied ? humanPath : aiPath, "idle")
      await chooseInMenu(page, row, act)
      if (act === "Delete task") {
        await page.locator(".modal-container .mod-warning").click()
      } else {
        const tomorrow = await page.evaluate((today) => {
          const [y, m, d] = today.split("-").map(Number)
          const date = new Date(y, m - 1, d + 1)
          return [date.getFullYear(), date.getMonth() + 1, date.getDate()].map((n) => String(n).padStart(2, "0")).join("-")
        }, await todayKey(page))
        const calendar = page.locator(".taskchute-move-calendar")
        const day = calendar.locator(`.taskchute-move-calendar__day[data-date="${tomorrow}"]`)
        if ((await day.count()) === 0) await calendar.locator(".taskchute-move-calendar__nav--next").click()
        await day.click()
      }
      await expect(row).toHaveCount(0)
      const { click, ready } = await readTimes(page)
      const now = await page.evaluate(() => performance.now())
      print(name, "2 row gone", "AI still getting ready", `${ready === 0 ? "yes" : "NO"}, ${(now - click).toFixed(0)} ms after the click`)
      await s.shot("2 row gone")

      await expect.poll(async () => (await readTimes(page)).ready, { timeout: 60_000 }).toBeGreaterThan(0)
      const times = await readTimes(page)
      print(name, "3 AI ready", "prepare ms", (times.ready - times.prepare).toFixed(0))
      await s.say("3 AI ready")

      const human = (await readRows(page)).find((r) => r.path === humanPath && r.state === "running")
      if (human) await page.locator(`.taskchute-view-root .task-item[data-instance-id="${human.id}"] .play-stop-button`).click()
      print(name, "4 human stopped", "clicked", human ? "yes" : "no running human row")
      await s.say("4 human stopped")

      await page.evaluate(() => window.app.workspace.detachLeavesOfType("taskchute-view"))
      await openTaskChute(page)
      await s.say("5 opened again")
      print(name, "end", "reached", "yes")
    })
  }
})
