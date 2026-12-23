import fs from "node:fs"
import path from "node:path"
import type { Locator, Page, TestInfo } from "@playwright/test"
import { expect, test } from "../../fixtures"
import {
  PLUGIN_ID,
  aiRunLogStatuses,
  aiRuns,
  completedTaskPaths,
  createLinkedPair,
  enableAiTasks,
  openTaskChute,
  readRunningTaskPaths,
  writeFakeClaude,
} from "../../helpers/aiTask"

// LEV-665 i6. What a user can still do about an AI that runs without a row,
// after its row was deleted while it got ready to start. Judges nothing about
// the product: every value is a `C1|step|what|value` line, so builds with and
// without the fix both run to the end.

const SHELL_SLEEP_SECONDS = 6
const ROWS = ".taskchute-view-root .task-item[data-instance-id]"

test.describe.configure({ timeout: 240_000 })

interface Row {
  id: string
  path: string
  state: "idle" | "running" | "done"
}

const print = (step: string, what: string, value: string) => console.log(`C1|${step}|${what}|${value}`)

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
      "AI run log": Object.values(aiRunLogStatuses(vaultDir)).join(" ") || "none",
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
    for (const [what, value] of Object.entries(JSON.parse(last) as Record<string, string>)) print(step, what, value)
    await this.shot(step)
  }

  async shot(step: string): Promise<void> {
    this.shots += 1
    await this.page.screenshot({ path: this.testInfo.outputPath(`${this.shots}-${step.replace(/[^a-z0-9]+/gi, "-")}.png`) })
  }
}

/** Notes when the preparation the click on ▶ asks for begins and ends. */
async function watchPreparation(page: Page): Promise<void> {
  await page.evaluate((id) => {
    interface Manager { prepareRun(...args: unknown[]): Promise<unknown> }
    const { aiTaskManager: manager } = window.app.plugins.plugins[id] as { aiTaskManager: Manager }
    const times = { begun: 0, ready: 0 }
    ;(window as unknown as { c1Times: typeof times }).c1Times = times
    const prepareRun = manager.prepareRun.bind(manager)
    manager.prepareRun = async (...args) => {
      times.begun = performance.now()
      try {
        return await prepareRun(...args)
      } finally {
        times.ready = performance.now()
      }
    }
  }, PLUGIN_ID)
}

const readTimes = (page: Page) =>
  page.evaluate(() => (window as unknown as { c1Times: { begun: number; ready: number } }).c1Times)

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

test("the AI row is deleted while the AI gets ready, then its run is closed in the AI Runs pane", async ({ obsidian }, testInfo) => {
  const { page, vaultDir } = obsidian
  const claude = writeFakeClaude(testInfo.outputPath("bin"), "runs-until-killed")
  await enableAiTasks(page, claude)
  const { humanPath, aiPath } = await createLinkedPair(page)
  await openTaskChute(page)
  await rowOf(page, humanPath, "idle")
  await rowOf(page, aiPath, "idle")
  await watchPreparation(page)
  const s = new Scene(page, vaultDir, humanPath, aiPath, testInfo)
  print("0", "made longer", `sleep ${SHELL_SLEEP_SECONDS} in the shell's startup file`)
  await s.say("1 before")

  await (await rowOf(page, humanPath, "idle")).locator(".play-stop-button").click()
  await rowOf(page, humanPath, "running")
  const aiRow = await rowOf(page, aiPath, "idle")
  await chooseInMenu(page, aiRow, "Delete task")
  await page.locator(".modal-container .mod-warning").click()
  await expect(aiRow).toHaveCount(0)
  const { begun, ready } = await readTimes(page)
  print("2 AI row deleted", "AI still getting ready", begun > 0 && ready === 0 ? "yes" : "NO")
  await s.shot("2 AI row deleted")

  await expect.poll(async () => (await readTimes(page)).ready, { timeout: 60_000 }).toBeGreaterThan(0)
  const times = await readTimes(page)
  print("3 AI ready", "prepare ms", (times.ready - times.begun).toFixed(0))
  await s.say("3 AI ready")

  const running = (await aiRuns(page)).some((run) => run.status === "running")
  const runRow = page.locator(".ai-run-pane__run").filter({ hasText: "AI review" })
  const listed = running && (await runRow.count()) > 0
  print("4 run closed in the pane", "clicked", listed ? "yes" : "no running AI in the pane")
  if (listed) {
    // The × takes pointer events only while its row is hovered.
    await runRow.first().hover()
    await runRow.first().locator(".ai-run-pane__run-close").click()
    const modal = page.locator(".modal-container .taskchute-confirm-modal")
    const asked = await modal.waitFor({ timeout: 5_000 }).then(() => true, () => false)
    print("4 run closed in the pane", "asks first", asked ? (await modal.innerText()).replace(/\s+/g, " ").trim() : "no")
    if (asked) {
      await s.shot("4 asks first")
      await modal.getByRole("button", { name: "Close all" }).click()
    }
  }
  await s.say("4 run closed in the pane")

  const human = (await readRows(page)).find((row) => row.path === humanPath && row.state === "running")
  print("5 human stopped", "clicked", human ? "yes" : "no running human row")
  if (human) await page.locator(`.taskchute-view-root .task-item[data-instance-id="${human.id}"] .play-stop-button`).click()
  await s.say("5 human stopped")

  await page.evaluate(() => window.app.workspace.detachLeavesOfType("taskchute-view"))
  await openTaskChute(page)
  await s.say("6 view opened again")

  await page.reload()
  await page.waitForFunction(() => window.app?.workspace?.layoutReady === true, undefined, { timeout: 60_000 })
  await page.waitForFunction((id) => !!window.app.plugins.plugins[id], PLUGIN_ID, { timeout: 60_000 })
  // The license stub lives in memory, so it goes again.
  await enableAiTasks(page, claude)
  await openTaskChute(page)
  await s.say("7 Obsidian reloaded")
  print("end", "reached", "yes")
})
