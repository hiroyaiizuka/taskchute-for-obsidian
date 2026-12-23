import fs from "node:fs"
import path from "node:path"
import type { Locator, Page, TestInfo } from "@playwright/test"
import { expect, test } from "../../fixtures"
import {
  type FakeClaudeBehaviour,
  PLUGIN_ID,
  TASK_FOLDER,
  aiRunLogStatuses,
  aiRuns,
  enableAiTasks,
  openTaskChute,
  todayKey,
  writeFakeClaude,
} from "../../helpers/aiTask"
import { readJsonFile } from "../../helpers/readJsonFile"
import { createNotes } from "../../helpers/vault"

// LEV-665 a1. What happens to a finished AI row when a not-started copy of its
// human task is deleted or moved. These scenes judge nothing about the product:
// every value is printed as an `A1|scene|step|what|value` line, so a build with
// and one without a fix both run to the end. Every operation on a task is a
// click a person can make. The only things set from inside are the AI licence,
// the fake `claude`, and (where a line says so) the backup interval.

const SIDE = process.env.A1_SIDE ?? "unknown"
const HUMAN = `${TASK_FOLDER}/Write report.md`
const AI = `${TASK_FOLDER}/AI review.md`
const LATER = `${TASK_FOLDER}/Later task.md`
const ROOT = ".taskchute-view-root"

test.describe.configure({ timeout: 240_000 })

const pad = (n: number) => String(n).padStart(2, "0")
function addDays(day: string, n: number): string {
  const [y, m, d] = day.split("-").map(Number)
  const date = new Date(y, m - 1, d + n)
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}
const weekday = (day: string) => {
  const [y, m, d] = day.split("-").map(Number)
  return new Date(y, m - 1, d).getDay()
}

interface AiNote {
  linked?: boolean
  /** Not due today, so the AI has no row until the human task starts it. */
  offToday?: boolean
}

function notes(today: string, ai: AiNote): Record<string, string> {
  const other = (weekday(today) + 3) % 7
  const cadence = ai.offToday
    ? ["routine_type: weekly", "routine_interval: 1", `weekdays: [${other}]`, `routine_weekday: ${other}`]
    : ["routine_type: daily", "routine_interval: 1"]
  const link = ai.linked === false ? [] : ["obsidian_sync:", "  enabled: true", '  taskTitle: "Write report"', "  matchType: exact"]
  const human = (id: string) => ["---", "tags:", "  - task", `taskId: ${id}`, `target_date: "${today}"`, "---", ""].join("\n")
  return {
    [HUMAN]: human("tc-task-a1-human"),
    [LATER]: human("tc-task-a1-later"),
    [AI]: [
      "---", "tags:", "  - task", "taskId: tc-task-a1-ai", "isRoutine: true", ...cadence, "routine_enabled: true",
      `routine_start: "${addDays(today, -14)}"`, "ai_task: true", "ai_task_host: claude", ...link,
      "---", "", "## Prompt", "", "Review the report.", "",
    ].join("\n"),
  }
}

type State = "idle" | "running" | "done"
interface RowNow { id: string; path: string; state: State }

/** One scene in one Obsidian: names its rows as they appear, and prints. */
class Scene {
  private readonly names = new Map<string, string>()
  private readonly counts = new Map<string, number>()
  private shots = 0

  constructor(
    readonly name: string,
    readonly page: Page,
    readonly vaultDir: string,
    readonly today: string,
    private readonly testInfo: TestInfo,
  ) {}

  print(step: string, what: string, value: string): void {
    console.log(`A1|${SIDE}|${this.name}|${step}|${what}|${value}`)
  }

  private nameOf(id: string, taskPath: string): string {
    const known = this.names.get(id)
    if (known) return known
    const kind = taskPath === HUMAN ? "H" : taskPath === AI ? "AI" : taskPath === LATER ? "Later" : path.basename(taskPath)
    const n = (this.counts.get(kind) ?? 0) + 1
    this.counts.set(kind, n)
    const name = `${kind}${n}${id.endsWith("_base") ? "(original)" : "(copy)"}`
    this.names.set(id, name)
    return name
  }

  async rows(): Promise<RowNow[]> {
    return this.page.locator(`${ROOT} .task-item[data-instance-id]`).evaluateAll((items) =>
      items.map((item) => ({
        id: item.getAttribute("data-instance-id") ?? "",
        path: item.getAttribute("data-task-path") ?? "",
        state: item.classList.contains("completed")
          ? ("done" as const)
          : item.querySelector(".play-stop-button")?.classList.contains("stop")
            ? ("running" as const)
            : ("idle" as const),
      })),
    )
  }

  private monthFile(day: string, kind: "tasks" | "state"): string {
    return path.join(this.vaultDir, "TaskChute", "Logs", `${day.slice(0, 7)}-${kind}.json`)
  }

  async log(day: string): Promise<{ entries: Array<{ id: string; path: string }>; completed: string }> {
    const file = this.monthFile(day, "tasks")
    if (!fs.existsSync(file)) return { entries: [], completed: "no file" }
    const parsed = await readJsonFile<{
      taskExecutions?: Record<string, Array<{ instanceId?: string; taskPath?: string }>>
      dailySummary?: Record<string, { completedTasks?: number }>
    }>(file)
    return {
      entries: (parsed.taskExecutions?.[day] ?? []).map((e) => ({ id: e.instanceId ?? "", path: e.taskPath ?? "" })),
      completed: String(parsed.dailySummary?.[day]?.completedTasks ?? "none"),
    }
  }

  /** Reads until rows and files stay the same for two seconds. */
  async settle(day: string): Promise<void> {
    const read = async () => {
      const files = ([day, this.today] as const).flatMap((d) => [this.monthFile(d, "tasks"), this.monthFile(d, "state")])
      return JSON.stringify([await this.rows(), files.map((f) => (fs.existsSync(f) ? fs.readFileSync(f, "utf8") : ""))])
    }
    let last = await read()
    let since = Date.now()
    const deadline = Date.now() + 30_000
    while (Date.now() - since < 2_000 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 250))
      const now = await read()
      if (now !== last) {
        last = now
        since = Date.now()
      }
    }
    if (Date.now() >= deadline) this.print("settle", "warning", "did not settle in 30 s")
  }

  /** Prints the rows on screen (of `day`), and what the files hold for it. */
  async say(step: string, day = this.today): Promise<void> {
    await this.settle(day)
    const when = day === this.today ? "today" : `today+${Math.round((Date.parse(day) - Date.parse(this.today)) / 86_400_000)}`
    const rows = (await this.rows()).map((r) => `${this.nameOf(r.id, r.path)}=${r.state}`)
    this.print(step, `rows ${when}`, rows.sort().join(" ") || "none")
    const { entries, completed } = await this.log(day)
    this.print(step, `log ${when}`, `${entries.map((e) => this.nameOf(e.id, e.path)).sort().join(" ") || "none"} completed=${completed}`)
    const state = this.monthFile(day, "state")
    if (fs.existsSync(state)) {
      const { days } = await readJsonFile<{
        days?: Record<string, {
          duplicatedInstances?: Array<{ instanceId?: string; originalPath?: string }>
          deletedInstances?: Array<{ instanceId?: string; path?: string; deletionType?: string }>
          hiddenRoutines?: Array<string | { path?: string; instanceId?: string | null }>
        }>
      }>(state)
      const d = days?.[day]
      const ref = (id?: string | null, p?: string) => (id ? this.nameOf(id, p ?? "") : path.basename(p ?? "?"))
      this.print(step, `state ${when}`, [
        `copies[${(d?.duplicatedInstances ?? []).map((e) => ref(e.instanceId, e.originalPath)).join(" ")}]`,
        `deleted[${(d?.deletedInstances ?? []).map((e) => `${ref(e.instanceId, e.path)}/${e.deletionType}`).join(" ")}]`,
        `hidden[${(d?.hiddenRoutines ?? []).map((e) => (typeof e === "string" ? e : ref(e.instanceId, e.path))).join(" ")}]`,
      ].join(" "))
    }
    this.print(step, "notices", (await this.takeNotices()).join(" / ") || "none")
    await this.shot(step)
  }

  /** Files beside the log: the notes, the AI's own run note, its live runs. */
  async files(step: string): Promise<void> {
    this.print(step, "human note", fs.existsSync(path.join(this.vaultDir, HUMAN)) ? "exists" : "GONE")
    const ai = fs.readFileSync(path.join(this.vaultDir, AI), "utf8")
    this.print(step, "AI note target_date", /^target_date: (.*)$/m.exec(ai)?.[1] ?? "none")
    this.print(step, "AI run notes", JSON.stringify(aiRunLogStatuses(this.vaultDir)))
    this.print(step, "AI runs", JSON.stringify((await aiRuns(this.page)).map((r) => r.status)))
    const inbox = path.join(this.vaultDir, "TaskChute", "Logs", "inbox")
    const lines: string[] = []
    if (fs.existsSync(inbox)) {
      for (const f of fs.readdirSync(inbox, { recursive: true, withFileTypes: true })) {
        if (!f.isFile() || !f.name.endsWith(".jsonl")) continue
        for (const line of fs.readFileSync(path.join(f.parentPath, f.name), "utf8").split("\n").filter(Boolean)) {
          const r = JSON.parse(line) as { op?: string; payload?: { instanceId?: string; taskPath?: string } }
          lines.push(`${r.op}:${r.payload?.instanceId ? this.nameOf(r.payload.instanceId, r.payload.taskPath ?? "") : "?"}`)
        }
      }
    }
    this.print(step, "change records", lines.join(" ") || "none")
  }

  /** Every backup half, and what it holds of today. */
  async backups(step: string): Promise<void> {
    const dir = path.join(this.vaultDir, "TaskChute", "Logs", "backups", this.today.slice(0, 7))
    const names = fs.existsSync(dir) ? fs.readdirSync(dir).sort() : []
    this.print(step, "backup files", String(names.length))
    for (const [i, name] of names.entries()) {
      const parsed = await readJsonFile<{
        taskExecutions?: Record<string, Array<{ instanceId?: string; taskPath?: string }>>
        days?: Record<string, { deletedInstances?: Array<{ instanceId?: string; path?: string }> }>
      }>(path.join(dir, name))
      const value = name.endsWith(".state.json")
        ? `state deleted[${(parsed.days?.[this.today]?.deletedInstances ?? []).map((e) => this.nameOf(e.instanceId ?? "", e.path ?? "")).join(" ")}]`
        : `log ${(parsed.taskExecutions?.[this.today] ?? []).map((e) => this.nameOf(e.instanceId ?? "", e.taskPath ?? "")).sort().join(" ") || "none"}`
      this.print(step, `backup ${i + 1}`, value)
    }
  }

  async watchNotices(): Promise<void> {
    await this.page.evaluate(() => {
      const w = window as unknown as { a1Notices?: string[] }
      if (w.a1Notices) return
      const seen: string[] = (w.a1Notices = [])
      new MutationObserver((changes) => {
        for (const change of changes) for (const node of Array.from(change.addedNodes)) {
          if (!(node instanceof HTMLElement)) continue
          for (const el of [node, ...Array.from(node.querySelectorAll<HTMLElement>(".notice"))]) {
            if (el.classList.contains("notice")) seen.push((el.textContent ?? "").trim())
          }
        }
      }).observe(document.body, { childList: true, subtree: true })
    })
  }

  private takeNotices(): Promise<string[]> {
    return this.page.evaluate(() => (window as unknown as { a1Notices?: string[] }).a1Notices?.splice(0) ?? [])
  }

  async shot(name: string): Promise<void> {
    this.shots += 1
    await this.page.screenshot({ path: this.testInfo.outputPath(`${pad(this.shots)}-${name.replace(/[^a-z0-9]+/gi, "-")}.png`) })
  }

  // --- what a person does ---------------------------------------------------

  async find(taskPath: string, state: State, copy?: boolean): Promise<Locator> {
    let id: string | undefined
    await expect
      .poll(async () => {
        const row = (await this.rows()).find((r) => r.path === taskPath && r.state === state && (copy === undefined || copy !== r.id.endsWith("_base")))
        id = row?.id
        return row !== undefined
      }, { message: `a ${state} row of ${taskPath}`, timeout: 30_000 })
      .toBe(true)
    return this.page.locator(`${ROOT} .task-item[data-instance-id="${id}"]`)
  }

  async count(taskPath: string, state: State): Promise<number> {
    return (await this.rows()).filter((r) => r.path === taskPath && r.state === state).length
  }

  async menu(row: Locator, label: string): Promise<void> {
    await row.locator(".settings-task-button").click()
    await this.page.locator(".task-settings-tooltip .tooltip-item", { hasText: label }).click()
  }

  async play(row: Locator): Promise<void> {
    await row.locator(".play-stop-button").click()
  }

  async duplicate(row: Locator, taskPath: string): Promise<void> {
    const before = (await this.rows()).filter((r) => r.path === taskPath).length
    await this.menu(row, "Duplicate task")
    await expect.poll(async () => (await this.rows()).filter((r) => r.path === taskPath).length).toBe(before + 1)
  }

  /** ⚙ → Delete task → Delete, printing what the question says. */
  async remove(step: string, row: Locator): Promise<void> {
    await this.menu(row, "Delete task")
    const dialog = this.page.locator(".modal-container .modal").last()
    await expect(dialog.locator(".mod-warning")).toBeVisible()
    this.print(step, "question", (await dialog.innerText()).replace(/\s+/g, " ").trim())
    await this.shot(`${step}-question`)
    await dialog.locator(".mod-warning").click()
    await expect(this.page.locator(".modal-container")).toHaveCount(0)
  }

  async moveTo(row: Locator, day: string): Promise<void> {
    await this.menu(row, "Move task")
    const calendar = this.page.locator(".taskchute-move-calendar")
    await expect(calendar).toBeVisible()
    const button = calendar.locator(`.taskchute-move-calendar__day[data-date="${day}"]`)
    if ((await button.count()) === 0) await calendar.locator(".taskchute-move-calendar__nav--next").click()
    await button.click()
    await expect(calendar).toHaveCount(0)
  }

  async goDays(n: number): Promise<void> {
    const arrows = this.page.locator(`${ROOT} .date-nav-arrow`)
    for (let i = 0; i < Math.abs(n); i += 1) {
      await (n > 0 ? arrows.last() : arrows.first()).click()
      await this.page.waitForTimeout(700)
    }
  }

  async openAgain(): Promise<void> {
    await this.page.evaluate(() => window.app.workspace.detachLeavesOfType("taskchute-view"))
    await openTaskChute(this.page)
  }

  /** Human ▶, the AI starts along, ends on its own, and both rows are done. */
  async runPair(row: Locator): Promise<void> {
    const ai = await this.count(AI, "done")
    const human = await this.count(HUMAN, "done")
    await this.play(row)
    await expect.poll(() => this.count(AI, "done"), { timeout: 40_000 }).toBe(ai + 1)
    await expect.poll(() => this.count(HUMAN, "done"), { timeout: 40_000 }).toBe(human + 1)
    await expect
      .poll(async () => (await this.log(this.today)).entries.length, { timeout: 40_000 })
      .toBe(ai + human + 2)
  }

  /** Runs `steps`; what goes wrong inside is printed, and fails the test. */
  async go(steps: () => Promise<void>): Promise<void> {
    try {
      await steps()
      this.print("end", "reached", "yes")
    } catch (error) {
      this.print("end", "reached", `NO ${String(error).replace(/\s+/g, " ").slice(0, 400)}`)
      throw error
    }
  }
}

async function begin(
  name: string,
  obsidian: { page: Page; vaultDir: string },
  testInfo: TestInfo,
  behaviour: FakeClaudeBehaviour,
  ai: AiNote = {},
): Promise<Scene> {
  const { page, vaultDir } = obsidian
  await enableAiTasks(page, writeFakeClaude(testInfo.outputPath("bin"), behaviour))
  const today = await todayKey(page)
  await createNotes(page, notes(today, ai))
  await openTaskChute(page)
  const scene = new Scene(name, page, vaultDir, today, testInfo)
  await scene.watchNotices()
  await scene.find(HUMAN, "idle")
  return scene
}

/** Which AI row did the work before the human copy is made. */
type Ran = "AI original" | "AI copy, not due today" | "AI copy, second round" | "AI copy, duplicated by hand"

async function aiHasRun(obsidian: { page: Page; vaultDir: string }, testInfo: TestInfo, name: string, ran: Ran): Promise<Scene> {
  const s = await begin(name, obsidian, testInfo, "finishes-on-its-own", { offToday: ran === "AI copy, not due today" })
  if (ran === "AI copy, duplicated by hand") {
    await s.duplicate(await s.find(AI, "idle"), AI)
    const copy = await s.find(AI, "idle", true)
    await s.runPair(copy)
  } else {
    await s.runPair(await s.find(HUMAN, "idle"))
  }
  if (ran === "AI copy, second round") {
    await s.duplicate(await s.find(HUMAN, "done"), HUMAN)
    await s.runPair(await s.find(HUMAN, "idle"))
  }
  await s.say("1 both done")
  if (ran === "AI copy, duplicated by hand") {
    await s.openAgain()
    await s.say("1b opened again")
  }
  return s
}

const RAN: Ran[] = ["AI original", "AI copy, not due today", "AI copy, second round", "AI copy, duplicated by hand"]

test.describe("A: a not-started copy of the human task is deleted", () => {
  for (const ran of RAN) {
    test(`A ${ran}`, async ({ obsidian }, testInfo) => {
      const s = await aiHasRun(obsidian, testInfo, `A ${ran}`, ran)
      await s.go(async () => {
        await s.duplicate(await s.find(HUMAN, "done"), HUMAN)
        await s.say("2 human duplicated")
        await s.files("2 human duplicated")
        await s.remove("3 copy deleted", await s.find(HUMAN, "idle"))
        await s.say("3 copy deleted")
        await s.files("3 copy deleted")
        await s.openAgain()
        await s.say("4 opened again")
      })
    })
  }

  test("A linked by hand in the routine settings", async ({ obsidian }, testInfo) => {
    const s = await begin("A linked by hand", obsidian, testInfo, "finishes-on-its-own", { linked: false })
    const { page } = obsidian
    await s.go(async () => {
      await (await s.find(AI, "idle")).locator(".routine-button").click()
      const modal = page.locator(".modal-container .routine-edit-modal")
      const link = modal.locator(".obsidian-task-link-fields")
      await link.scrollIntoViewIfNeeded()
      await link.locator(".obsidian-task-link-enabled").check()
      await link.locator(".obsidian-task-link-title").fill("Write")
      await link.locator(".obsidian-task-link-suggestion", { hasText: "Write report" }).click()
      const time = modal.locator('input[type="time"]')
      await expect(time).toBeEnabled()
      await time.fill("09:00")
      await s.shot("0-link")
      await modal.getByRole("button", { name: "Save", exact: true }).click()
      await expect(page.locator(".modal-container")).toHaveCount(0)
      await expect
        .poll(() => fs.readFileSync(path.join(obsidian.vaultDir, AI), "utf8"), { timeout: 20_000 })
        .toContain("obsidian_sync")
      await s.say("0 linked")
      await s.runPair(await s.find(HUMAN, "idle"))
      await s.say("1 both done")
      await s.duplicate(await s.find(HUMAN, "done"), HUMAN)
      await s.remove("3 copy deleted", await s.find(HUMAN, "idle"))
      await s.say("3 copy deleted")
    })
  })

  test("A deleted from the right-click menu", async ({ obsidian }, testInfo) => {
    const s = await aiHasRun(obsidian, testInfo, "A right-click", "AI original")
    const { page } = obsidian
    await s.go(async () => {
      await s.duplicate(await s.find(HUMAN, "done"), HUMAN)
      await (await s.find(HUMAN, "idle")).click({ button: "right" })
      await page.locator(".menu .menu-item", { hasText: "Delete task" }).click()
      await page.waitForTimeout(1_500)
      const asked = await page.locator(".modal-container").count()
      s.print("3 copy deleted", "question", asked > 0 ? "asked" : "not asked")
      if (asked > 0) await page.locator(".modal-container .mod-warning").click()
      await s.say("3 copy deleted")
    })
  })
})

test.describe("B: a not-started copy of the human task is moved to another day", () => {
  for (const ran of RAN) {
    test(`B ${ran}`, async ({ obsidian }, testInfo) => {
      const s = await aiHasRun(obsidian, testInfo, `B ${ran}`, ran)
      const tomorrow = addDays(s.today, 1)
      await s.go(async () => {
        await s.duplicate(await s.find(HUMAN, "done"), HUMAN)
        await s.say("2 human duplicated")
        await s.moveTo(await s.find(HUMAN, "idle"), tomorrow)
        await s.say("3 copy moved")
        await s.files("3 copy moved")
        await s.goDays(1)
        await s.say("4 tomorrow", tomorrow)
        // Can the move be taken back? Every AI copy found on tomorrow is moved to today again.
        const back = (await s.rows()).filter((r) => r.path === AI && !r.id.endsWith("_base"))
        s.print("5 moved back", "AI copies on tomorrow", String(back.length))
        for (const row of back) {
          await s.moveTo(obsidian.page.locator(`${ROOT} .task-item[data-instance-id="${row.id}"]`), s.today)
          await s.settle(tomorrow)
        }
        await s.goDays(-1)
        await s.say("5 moved back")
      })
    })
  }

  test("B a week ahead", async ({ obsidian }, testInfo) => {
    const s = await aiHasRun(obsidian, testInfo, "B a week ahead", "AI original")
    await s.go(async () => {
      await s.duplicate(await s.find(HUMAN, "done"), HUMAN)
      await s.moveTo(await s.find(HUMAN, "idle"), addDays(s.today, 7))
      await s.say("3 copy moved")
      await s.files("3 copy moved")
      await s.goDays(1)
      // The AI is a daily routine: it belongs on every day.
      await s.say("4 tomorrow", addDays(s.today, 1))
      await s.goDays(5)
      await s.say("5 the day before", addDays(s.today, 6))
      await s.goDays(1)
      await s.say("6 a week ahead", addDays(s.today, 7))
    })
  })
})

test.describe("C: the same while the AI has not finished", () => {
  test("C AI running, copy deleted", async ({ obsidian }, testInfo) => {
    const s = await begin("C running deleted", obsidian, testInfo, "runs-until-killed")
    await s.go(async () => {
      await s.play(await s.find(HUMAN, "idle"))
      await s.find(AI, "running")
      await s.say("1 both running")
      await s.duplicate(await s.find(HUMAN, "running"), HUMAN)
      await s.say("2 human duplicated")
      await s.files("2 human duplicated")
      await s.remove("3 copy deleted", await s.find(HUMAN, "idle"))
      await s.say("3 copy deleted")
      await s.files("3 copy deleted")
    })
  })

  test("C AI running, copy moved to tomorrow", async ({ obsidian }, testInfo) => {
    const s = await begin("C running moved", obsidian, testInfo, "runs-until-killed")
    const tomorrow = addDays(s.today, 1)
    await s.go(async () => {
      await s.play(await s.find(HUMAN, "idle"))
      await s.find(AI, "running")
      await s.duplicate(await s.find(HUMAN, "running"), HUMAN)
      await s.say("2 human duplicated")
      await s.moveTo(await s.find(HUMAN, "idle"), tomorrow)
      await s.say("3 copy moved")
      await s.files("3 copy moved")
      await s.goDays(1)
      await s.say("4 tomorrow", tomorrow)
    })
  })

  test("C AI not started, copy deleted, then the original is started", async ({ obsidian }, testInfo) => {
    const s = await begin("C idle deleted", obsidian, testInfo, "finishes-on-its-own")
    await s.go(async () => {
      await s.find(AI, "idle")
      await s.duplicate(await s.find(HUMAN, "idle", false), HUMAN)
      await s.say("2 human duplicated")
      await s.remove("3 copy deleted", await s.find(HUMAN, "idle", true))
      await s.say("3 copy deleted")
      await s.play(await s.find(HUMAN, "idle"))
      await s.page.waitForTimeout(8_000)
      await s.say("4 original started")
      await s.files("4 original started")
    })
  })
})

test.describe("D: rows whose deletion is meant to take the partner, and the other direction", () => {
  test("D the finished human row is deleted", async ({ obsidian }, testInfo) => {
    const s = await aiHasRun(obsidian, testInfo, "D done human deleted", "AI original")
    await s.go(async () => {
      await s.remove("3 human deleted", await s.find(HUMAN, "done"))
      await s.say("3 human deleted")
      await s.files("3 human deleted")
    })
  })

  test("D the human copy did the work, the not-started original is deleted", async ({ obsidian }, testInfo) => {
    const s = await begin("D idle original deleted", obsidian, testInfo, "finishes-on-its-own")
    await s.go(async () => {
      await s.duplicate(await s.find(HUMAN, "idle", false), HUMAN)
      await s.runPair(await s.find(HUMAN, "idle", true))
      await s.say("1 both done")
      await s.remove("3 original deleted", await s.find(HUMAN, "idle", false))
      await s.say("3 original deleted")
      await s.files("3 original deleted")
    })
  })

  test("D a not-started copy of the AI is deleted after both are done", async ({ obsidian }, testInfo) => {
    const s = await aiHasRun(obsidian, testInfo, "D AI copy deleted", "AI original")
    await s.go(async () => {
      await s.duplicate(await s.find(AI, "done"), AI)
      await s.say("2 AI duplicated")
      await s.files("2 AI duplicated")
      await s.remove("3 AI copy deleted", await s.find(AI, "idle"))
      await s.say("3 AI copy deleted")
      await s.files("3 AI copy deleted")
    })
  })
})

test.describe("R: getting the record back", () => {
  for (const due of [false, true]) {
    const name = due ? "R backup due at the deletion" : "R backup taken before the AI was done"
    test(name, async ({ obsidian }, testInfo) => {
      const s = await aiHasRun(obsidian, testInfo, name, "AI original")
      const { page } = obsidian
      await s.go(async () => {
        await s.duplicate(await s.find(HUMAN, "done"), HUMAN)
        await s.say("2 human duplicated")
        await s.backups("2 human duplicated")
        if (due) {
          // Stands in for "two hours have passed since the last backup".
          await page.evaluate((id) => {
            const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown> }
            plugin.settings.backupIntervalHours = 0.0003
          }, PLUGIN_ID)
          await page.waitForTimeout(1_500)
          s.print("3 copy deleted", "backup interval", "set to about a second for this deletion")
        }
        await s.remove("3 copy deleted", await s.find(HUMAN, "idle"))
        await page.waitForTimeout(500)
        await page.evaluate((id) => {
          const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown> }
          plugin.settings.backupIntervalHours = 2
        }, PLUGIN_ID)
        await s.say("3 copy deleted")
        await s.backups("3 copy deleted")

        // 1. Undo.
        await page.locator(`${ROOT} .task-list-container, ${ROOT}`).first().focus().catch(() => undefined)
        await page.keyboard.press("ControlOrMeta+z")
        await s.say("4 undo key")

        // Work done after the deletion, to see what a restore takes along.
        await s.play(await s.find(LATER, "idle"))
        await s.play(await s.find(LATER, "running"))
        await s.find(LATER, "done")
        await expect.poll(async () => (await s.log(s.today)).entries.some((e) => e.path === LATER), { timeout: 30_000 }).toBe(true)
        await s.say("5 later task done")

        // 2. Log → Restore data, each version, newest first.
        await page.locator(`${ROOT} .drawer-toggle`).click()
        await page.locator('.navigation-nav-item[data-section="log"]').click()
        await page.locator(".taskchute-log-modal .restore-button").click()
        const versions = await page.locator(".backup-entry").count()
        s.print("6 restored", "versions offered", String(versions))
        if (versions > 0) {
          await page.locator(".backup-entry").first().click()
          await page.locator(".backup-restore-button").click()
          const ask = page.locator(".backup-confirm-modal")
          await expect(ask).toBeVisible()
          s.print("6 restored", "question", (await ask.innerText()).replace(/\s+/g, " ").trim())
          await s.shot("6-restore-question")
          await ask.locator(".backup-confirm-button").click()
          await expect(page.locator(".modal-container")).toHaveCount(0)
          await s.say("6 restored")
          await s.openAgain()
          await s.say("7 opened again")
          await s.files("7 opened again")
        }
      })
    })
  }

  test("R add task", async ({ obsidian }, testInfo) => {
    const s = await aiHasRun(obsidian, testInfo, "R add task", "AI original")
    const { page } = obsidian
    await s.go(async () => {
      await s.duplicate(await s.find(HUMAN, "done"), HUMAN)
      await s.remove("3 copy deleted", await s.find(HUMAN, "idle"))
      await s.say("3 copy deleted")
      await page.locator(`${ROOT} .add-task-button`).click()
      const name = page.locator(".modal-container input").first()
      await name.click()
      await name.pressSequentially("AI rev", { delay: 30 })
      const suggestion = page.locator(".suggestion-item", { hasText: "AI review" }).first()
      await expect(suggestion).toBeVisible()
      await suggestion.click()
      s.print("4 added again", "restore banner", (await page.locator(".task-restore-banner").isVisible()) ? "shown" : "not shown")
      await s.shot("4-add-task")
      await page.locator(".modal-container").getByRole("button", { name: "Save", exact: true }).click()
      await expect(page.locator(".modal-container")).toHaveCount(0)
      await s.say("4 added again")
      await s.files("4 added again")
    })
  })
})
