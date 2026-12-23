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

// LEV-665 a1, second round. What happens to the human side when a not-started
// copy of its linked AI routine is deleted or moved, what can be brought back,
// and whether the pair still works afterwards. These scenes judge nothing about
// the product: every value is printed as an `A2|side|scene|step|what|value`
// line, so a build with and one without a fix both run to the end. Set from
// inside rather than by a click: the AI licence, the fake `claude`, the backup
// interval, and the rename of a note.

const SIDE = process.env.A1_SIDE ?? "unknown"
const HUMAN = `${TASK_FOLDER}/Write report.md`
const AI = `${TASK_FOLDER}/AI review.md`
const RENAMED = `${TASK_FOLDER}/Write report two.md`
const BODY = "The words a person wrote in this note."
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
  /** The human task is a daily routine as well. */
  humanRoutine?: boolean
}

function notes(today: string, ai: AiNote): Record<string, string> {
  const other = (weekday(today) + 3) % 7
  const cadence = ai.offToday
    ? ["routine_type: weekly", "routine_interval: 1", `weekdays: [${other}]`, `routine_weekday: ${other}`]
    : ["routine_type: daily", "routine_interval: 1"]
  const link = ai.linked === false ? [] : ["obsidian_sync:", "  enabled: true", '  taskTitle: "Write report"', "  matchType: exact"]
  const human = (id: string, routine = false) => [
    "---", "tags:", "  - task", `taskId: ${id}`,
    ...(routine
      ? ["isRoutine: true", "routine_type: daily", "routine_interval: 1", "routine_enabled: true", `routine_start: "${addDays(today, -14)}"`]
      : [`target_date: "${today}"`]),
    "---", "", BODY, "",
  ].join("\n")
  return {
    [HUMAN]: human("tc-task-a1-human", ai.humanRoutine),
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
    console.log(`A2|${SIDE}|${this.name}|${step}|${what}|${value}`)
  }

  private nameOf(id: string, taskPath: string): string {
    const known = this.names.get(id)
    if (known) return known
    const kind = taskPath === HUMAN || taskPath === RENAMED ? "H" : taskPath === AI ? "AI" : taskPath === LATER ? "Later" : path.basename(taskPath)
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
    const note = [HUMAN, RENAMED].map((p) => path.join(this.vaultDir, p)).find((p) => fs.existsSync(p))
    const text = note ? fs.readFileSync(note, "utf8") : ""
    this.print(step, "human note", note ? "exists" : "GONE")
    this.print(step, "human note body", note ? (text.includes(BODY) ? "kept" : "LOST") : "no note")
    this.print(step, "human note target_date", /^target_date: (.*)$/m.exec(text)?.[1] ?? "none")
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

  /** Every file named after the human task, other than the note in its place. */
  leftovers(): string[] {
    const found: string[] = []
    const walk = (dir: string) => {
      if (!fs.existsSync(dir)) return
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) walk(full)
        else if (entry.name.startsWith("Write report") && full !== path.join(this.vaultDir, HUMAN)) found.push(full)
      }
    }
    walk(this.testInfo.outputDir)
    // The trash follows XDG_DATA_HOME when the runner sets one.
    if (process.platform === "linux" && process.env.XDG_DATA_HOME) walk(path.join(process.env.XDG_DATA_HOME, "Trash"))
    return found
  }

  /** Records how the product gets rid of a note, and lets it do so. */
  async watchDeletions(): Promise<void> {
    await this.page.evaluate(() => {
      const seen: string[] = []
      ;(window as unknown as { a2Calls?: string[] }).a2Calls = seen
      const wrap = (owner: object, name: string, label: string) => {
        const methods = owner as Record<string, (...args: unknown[]) => unknown>
        const original = methods[name].bind(owner)
        methods[name] = (...args: unknown[]) => {
          const file = args[0] as { path?: string }
          seen.push(`${label}(${file?.path ?? "?"}${args.length > 1 ? `, ${String(args[1])}` : ""})`)
          return original(...args)
        }
      }
      const app = window.app as unknown as { fileManager: object; vault: object }
      wrap(app.fileManager, "trashFile", "fileManager.trashFile")
      wrap(app.vault, "trash", "vault.trash")
      wrap(app.vault, "delete", "vault.delete")
    })
  }

  async whereNoteWent(step: string): Promise<void> {
    const { calls, option } = await this.page.evaluate(() => ({
      calls: (window as unknown as { a2Calls?: string[] }).a2Calls ?? [],
      option: String((window.app.vault as unknown as { getConfig?: (key: string) => unknown }).getConfig?.("trashOption")),
    }))
    this.print(step, "deleted files setting", option)
    this.print(step, "calls", calls.join(" / ") || "none")
    this.print(step, "note found in", this.leftovers().map((p) => path.relative(this.testInfo.outputDir, p)).join(" / ") || "nowhere")
  }

  /** Copies the note from the trash to its place, as a person would. */
  async putNoteBack(step: string): Promise<void> {
    const place = path.join(this.vaultDir, HUMAN)
    const from = this.leftovers().find((p) => p.endsWith(".md"))
    if (fs.existsSync(place) || !from) {
      this.print(step, "put back", fs.existsSync(place) ? "a note is in its place already" : "no note to put back")
    } else {
      fs.copyFileSync(from, place)
      await this.page.waitForFunction((p) => {
        const app = window.app as unknown as { metadataCache: { getCache(path: string): { frontmatter?: unknown } | null } }
        return !!app.metadataCache.getCache(p)?.frontmatter
      }, HUMAN, { timeout: 30_000 })
      this.print(step, "put back", "yes")
    }
    await this.say(step)
    await this.files(step)
  }

  /** ＋ → the task's name → Restore, when the banner offers it. */
  async restoreFromAddTask(step: string): Promise<void> {
    await this.page.locator(`${ROOT} .add-task-button`).click()
    const name = this.page.locator(".modal-container input").first()
    await name.click()
    await name.pressSequentially("Write report", { delay: 30 })
    await this.page.waitForTimeout(500)
    const banner = this.page.locator(".task-restore-banner")
    const offered = await banner.isVisible()
    this.print(step, "restore banner", offered ? (await banner.innerText()).replace(/\s+/g, " ").trim() : "not shown")
    await this.shot(`${step}-add-task`)
    // The suggestion list can lie over the button.
    if (offered) await banner.locator(".task-restore-button").dispatchEvent("click")
    else await this.page.locator(".modal-container").getByRole("button", { name: "Cancel", exact: true }).dispatchEvent("click")
    await expect(this.page.locator(".modal-container")).toHaveCount(0)
    await this.say(step)
    await this.files(step)
  }

  /** Stands in for the two hours between backups: due at once, or not for long. */
  async backupHours(hours: number): Promise<void> {
    await this.page.evaluate(([id, value]) => {
      const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown> }
      plugin.settings.backupIntervalHours = value
    }, [PLUGIN_ID, hours] as const)
  }

  /** Log → Restore data, the newest version. */
  async restoreData(step: string): Promise<void> {
    const { page } = this
    await page.locator(`${ROOT} .drawer-toggle`).click()
    await page.locator('.navigation-nav-item[data-section="log"]').click()
    await page.locator(".taskchute-log-modal .restore-button").click()
    await page.locator(".backup-entry").first().click()
    await page.locator(".backup-restore-button").click()
    const ask = page.locator(".backup-confirm-modal")
    await expect(ask).toBeVisible()
    await ask.locator(".backup-confirm-button").click()
    await expect(page.locator(".modal-container")).toHaveCount(0)
    await this.openAgain()
    await this.say(step)
    await this.files(step)
  }

  /** Stops what still runs of `taskPath`, and says what became of the other. */
  async stopIfRunning(step: string, taskPath: string): Promise<void> {
    if ((await this.count(taskPath, "running")) === 0) this.print(step, "stopped", "no running row left to stop")
    else {
      await this.play(await this.find(taskPath, "running"))
      await this.page.waitForTimeout(3_000)
      this.print(step, "stopped", "yes")
    }
    await this.say(step)
    await this.files(step)
  }

  /** A next round: the finished human row is duplicated and started. */
  async nextRound(step: string): Promise<void> {
    if ((await this.count(HUMAN, "done")) === 0) {
      this.print(step, "next round", "no finished human row left")
      return
    }
    await this.duplicate(await this.find(HUMAN, "done"), HUMAN)
    await this.play(await this.find(HUMAN, "idle"))
    // The fake AI takes three seconds; a second one would show by then.
    await this.page.waitForTimeout(10_000)
    await this.say(step)
    await this.files(step)
    await this.openAgain()
    await this.say(`${step}, opened again`)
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

async function bothDone(obsidian: { page: Page; vaultDir: string }, testInfo: TestInfo, name: string, ai: AiNote = {}): Promise<Scene> {
  const s = await begin(name, obsidian, testInfo, "finishes-on-its-own", ai)
  await s.watchDeletions()
  await s.runPair(await s.find(HUMAN, "idle"))
  await s.say("1 both done")
  await s.files("1 both done")
  return s
}

async function bothRunning(obsidian: { page: Page; vaultDir: string }, testInfo: TestInfo, name: string): Promise<Scene> {
  const s = await begin(name, obsidian, testInfo, "runs-until-killed")
  await s.watchDeletions()
  await s.play(await s.find(HUMAN, "idle"))
  await s.find(AI, "running")
  await s.find(HUMAN, "running")
  await s.say("1 both running")
  return s
}

/** Both done, then the not-started AI copy is made and deleted with a backup due. */
async function aiCopyDeleted(obsidian: { page: Page; vaultDir: string }, testInfo: TestInfo, name: string, ai: AiNote = {}): Promise<Scene> {
  const s = await bothDone(obsidian, testInfo, name, ai)
  await s.duplicate(await s.find(AI, "done"), AI)
  await s.settle(s.today)
  await s.backupHours(0.0003)
  await s.page.waitForTimeout(1_500)
  await s.remove("3 AI copy deleted", await s.find(AI, "idle"))
  await s.page.waitForTimeout(500)
  await s.backupHours(2)
  await s.say("3 AI copy deleted")
  await s.files("3 AI copy deleted")
  await s.backups("3 AI copy deleted")
  await s.whereNoteWent("3 AI copy deleted")
  return s
}

test.describe("T: the human note after a not-started AI copy was deleted", () => {
  test("T the note is put back from the trash first", async ({ obsidian }, testInfo) => {
    const s = await aiCopyDeleted(obsidian, testInfo, "T note first")
    await s.go(async () => {
      await s.putNoteBack("4 note put back")
      await s.openAgain()
      await s.say("5 opened again")
      await s.restoreFromAddTask("6 restored from add task")
      await s.restoreData("7 data restored")
    })
  })

  test("T restored from add task first", async ({ obsidian }, testInfo) => {
    const s = await aiCopyDeleted(obsidian, testInfo, "T add task first")
    await s.go(async () => {
      await s.restoreFromAddTask("4 restored from add task")
      await s.restoreData("5 data restored")
    })
  })

  test("T data restored first", async ({ obsidian }, testInfo) => {
    const s = await aiCopyDeleted(obsidian, testInfo, "T data first")
    await s.go(async () => {
      await s.restoreData("4 data restored")
      await s.putNoteBack("5 note put back")
      await s.openAgain()
      await s.say("6 opened again")
    })
  })

  test("T the human task is a routine", async ({ obsidian }, testInfo) => {
    const s = await aiCopyDeleted(obsidian, testInfo, "T human routine", { humanRoutine: true })
    await s.go(async () => {
      await s.openAgain()
      await s.say("4 opened again")
      await s.goDays(1)
      await s.say("5 tomorrow", addDays(s.today, 1))
    })
  })
})

test.describe("U: a not-started AI copy is moved to tomorrow", () => {
  test("U both are done", async ({ obsidian }, testInfo) => {
    const s = await bothDone(obsidian, testInfo, "U both done")
    const tomorrow = addDays(s.today, 1)
    await s.go(async () => {
      await s.duplicate(await s.find(AI, "done"), AI)
      await s.moveTo(await s.find(AI, "idle"), tomorrow)
      await s.say("3 AI copy moved")
      await s.files("3 AI copy moved")
      await s.openAgain()
      await s.say("4 opened again")
      await s.goDays(1)
      await s.say("5 tomorrow", tomorrow)
    })
  })
})

test.describe("V: the human row is at work again, the AI is done", () => {
  for (const how of ["deleted", "moved"] as const) {
    test(`V AI copy ${how}`, async ({ obsidian }, testInfo) => {
      const s = await bothDone(obsidian, testInfo, `V AI copy ${how}`)
      const { page } = obsidian
      const tomorrow = addDays(s.today, 1)
      await s.go(async () => {
        // With AI tasks on, the human row would start the AI again: they are off for this step.
        await page.evaluate((id) => {
          const { licenseManager: license } = window.app.plugins.plugins[id] as {
            licenseManager: { isActive: () => boolean; state: unknown; listeners: Set<(state: unknown) => void> }
          }
          const off = { status: "inactive" }
          license.state = off
          license.isActive = () => false
          for (const listener of license.listeners) listener(off)
        }, PLUGIN_ID)
        await page.waitForFunction((id) => !(window.app.plugins.plugins[id] as { aiTaskManager?: unknown }).aiTaskManager, PLUGIN_ID)
        await (await s.find(HUMAN, "done")).locator(".task-time-stop").click()
        await page.locator(".taskchute-time-popup-btn-reset").click()
        await s.find(HUMAN, "running")
        await enableAiTasks(page, writeFakeClaude(testInfo.outputPath("bin"), "finishes-on-its-own"))
        await s.say("2 human at work again")
        await s.duplicate(await s.find(AI, "done"), AI)
        if (how === "deleted") await s.remove("3 AI copy deleted", await s.find(AI, "idle"))
        else await s.moveTo(await s.find(AI, "idle"), tomorrow)
        await s.say(`3 AI copy ${how}`)
        await s.files(`3 AI copy ${how}`)
        await s.whereNoteWent(`3 AI copy ${how}`)
        await s.stopIfRunning("4 human stopped", HUMAN)
        if (how === "moved") {
          await s.goDays(1)
          await s.say("5 tomorrow", tomorrow)
        }
      })
    })
  }
})

test.describe("W: is the pair still a pair afterwards", () => {
  for (const copied of ["human", "AI"] as const) {
    for (const stopped of ["human", "AI"] as const) {
      test(`W both running, ${copied} copy deleted, ${stopped} stopped`, async ({ obsidian }, testInfo) => {
        const s = await bothRunning(obsidian, testInfo, `W ${copied} copy deleted, ${stopped} stopped`)
        await s.go(async () => {
          const note = copied === "human" ? HUMAN : AI
          await s.duplicate(await s.find(note, "running"), note)
          await s.remove("3 copy deleted", await s.find(note, "idle"))
          await s.say("3 copy deleted")
          await s.files("3 copy deleted")
          await s.stopIfRunning(`4 ${stopped} stopped`, stopped === "human" ? HUMAN : AI)
        })
      })
    }
  }

  for (const stopped of ["human", "AI"] as const) {
    test(`W renamed at work, AI copy deleted, ${stopped} stopped`, async ({ obsidian }, testInfo) => {
      const s = await bothRunning(obsidian, testInfo, `W renamed, AI copy deleted, ${stopped} stopped`)
      const { page } = obsidian
      await s.go(async () => {
        await page.evaluate(async ([from, to]) => {
          const app = window.app as unknown as {
            vault: { getAbstractFileByPath(path: string): object | null }
            fileManager: { renameFile(file: object, to: string): Promise<void> }
          }
          const file = app.vault.getAbstractFileByPath(from)
          if (!file) throw new Error("no note to rename")
          await app.fileManager.renameFile(file, to)
        }, [HUMAN, RENAMED] as const)
        await s.find(RENAMED, "running")
        await s.say("2 human renamed")
        await s.duplicate(await s.find(AI, "running"), AI)
        await s.remove("3 copy deleted", await s.find(AI, "idle"))
        await s.say("3 copy deleted")
        await s.files("3 copy deleted")
        await s.stopIfRunning(`4 ${stopped} stopped`, stopped === "human" ? RENAMED : AI)
      })
    })
  }

  for (const note of [HUMAN, AI]) {
    const copied = note === HUMAN ? "human" : "AI"
    test(`W both done, ${copied} copy deleted, next round`, async ({ obsidian }, testInfo) => {
      const s = await bothDone(obsidian, testInfo, `W done, ${copied} copy deleted, next round`)
      await s.go(async () => {
        await s.duplicate(await s.find(note, "done"), note)
        await s.remove("3 copy deleted", await s.find(note, "idle"))
        await s.say("3 copy deleted")
        await s.nextRound("4 next round")
      })
    })
  }
})
