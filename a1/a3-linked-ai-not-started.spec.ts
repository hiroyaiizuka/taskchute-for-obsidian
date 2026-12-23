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

// LEV-665 a1, third round. What happens to a human task and its note when the
// linked AI row is deleted and neither of the two has been started; the same
// with the pair done or running, and with the human row deleted instead, to
// compare. These scenes judge nothing about the product: every value is printed
// as an `A3|side|scene|step|what|value` line, so a build with and one without a
// fix both run to the end. Set from inside rather than by a click: the AI
// licence, the fake `claude`, and the backup interval.

const SIDE = process.env.A1_SIDE ?? "unknown"
const HUMAN = `${TASK_FOLDER}/Write report.md`
const AI = `${TASK_FOLDER}/AI review.md`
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
    console.log(`A3|${SIDE}|${this.name}|${step}|${what}|${value}`)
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
    const note = [path.join(this.vaultDir, HUMAN)].find((p) => fs.existsSync(p))
    const text = note ? fs.readFileSync(note, "utf8") : ""
    this.print(step, "human note", note ? "exists" : "GONE")
    this.print(step, "human note body", note ? (text.includes(BODY) ? "kept" : "LOST") : "no note")
    this.print(step, "human note target_date", /^target_date: (.*)$/m.exec(text)?.[1] ?? "none")
    const aiNote = path.join(this.vaultDir, AI)
    const ai = fs.existsSync(aiNote) ? fs.readFileSync(aiNote, "utf8") : ""
    this.print(step, "AI note", ai ? "exists" : "GONE")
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

  /** Right click → Delete task, printing whether anything is asked. */
  async removeByRightClick(step: string, row: Locator): Promise<void> {
    await row.click({ button: "right" })
    await this.page.locator(".menu .menu-item", { hasText: "Delete task" }).click()
    await this.page.waitForTimeout(1_500)
    const dialog = this.page.locator(".modal-container .modal")
    const asked = (await dialog.count()) > 0
    this.print(step, "question", asked ? (await dialog.last().innerText()).replace(/\s+/g, " ").trim() : "not asked")
    if (asked) await dialog.last().locator(".mod-warning").click()
    await expect(this.page.locator(".modal-container")).toHaveCount(0)
  }

  /** ＋ → pick the task from the suggestions → Save with "Reuse" kept. */
  async reuseFromAddTask(step: string): Promise<void> {
    await this.page.locator(`${ROOT} .add-task-button`).click()
    const name = this.page.locator(".modal-container input").first()
    await name.click()
    await name.pressSequentially("Write repo", { delay: 30 })
    const suggestion = this.page.locator(".suggestion-item", { hasText: "Write report" }).first()
    await expect(suggestion).toBeVisible()
    await suggestion.click()
    await this.shot(`${step}-add-task`)
    await this.page.locator(".modal-container").getByRole("button", { name: "Save" }).click()
    await expect(this.page.locator(".modal-container")).toHaveCount(0)
    await this.say(step)
    await this.files(step)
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

  /** Every file named after either task, other than the notes in their place. */
  leftovers(): string[] {
    const found: string[] = []
    const walk = (dir: string) => {
      if (!fs.existsSync(dir)) return
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) walk(full)
        else if (/^(Write report|AI review)/.test(entry.name) && ![HUMAN, AI].some((p) => full === path.join(this.vaultDir, p))) found.push(full)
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
      ;(window as unknown as { a3Calls?: string[] }).a3Calls = seen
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
      calls: (window as unknown as { a3Calls?: string[] }).a3Calls ?? [],
      option: String((window.app.vault as unknown as { getConfig?: (key: string) => unknown }).getConfig?.("trashOption")),
    }))
    this.print(step, "deleted files setting", option)
    this.print(step, "calls", calls.join(" / ") || "none")
    this.print(step, "note found in", this.leftovers().map((p) => path.relative(this.testInfo.outputDir, p)).join(" / ") || "nowhere")
  }

  /** Copies the note from the trash to its place, as a person would. */
  async putNoteBack(step: string): Promise<void> {
    const place = path.join(this.vaultDir, HUMAN)
    const from = this.leftovers().find((p) => p.endsWith("Write report.md"))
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
    await page.waitForTimeout(500)
    if ((await page.locator(".backup-entry").count()) === 0) {
      this.print(step, "restore data", "no backup listed")
      return
    }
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

type Obsidian = { page: Page; vaultDir: string }

/** Both rows are the original ones and neither has been started. */
async function bothIdle(obsidian: Obsidian, testInfo: TestInfo, name: string, ai: AiNote = {}): Promise<Scene> {
  const s = await begin(name, obsidian, testInfo, "finishes-on-its-own", ai)
  await s.watchDeletions()
  await s.find(AI, "idle")
  await s.say("1 both idle")
  await s.files("1 both idle")
  return s
}

/** What a deletion left, now, after opening again, and on the next day. */
async function tellAfter(s: Scene, step: string): Promise<void> {
  const tomorrow = addDays(s.today, 1)
  await s.say(step)
  await s.files(step)
  await s.whereNoteWent(step)
  await s.openAgain()
  await s.say("4 opened again")
  await s.files("4 opened again")
  await s.goDays(1)
  await s.say("5 tomorrow", tomorrow)
  await s.files("5 tomorrow")
  await s.goDays(-1)
  await s.settle(s.today)
}

const KINDS = [["not a routine", false], ["routine", true]] as const

test.describe("N: neither row has been started, the AI row is deleted", () => {
  for (const [kind, humanRoutine] of KINDS) {
    test(`N AI original, human ${kind}`, async ({ obsidian }, testInfo) => {
      const s = await bothIdle(obsidian, testInfo, `N AI original, human ${kind}`, { humanRoutine })
      await s.go(async () => {
        await s.remove("3 deleted", await s.find(AI, "idle"))
        await tellAfter(s, "3 deleted")
      })
    })

    test(`N AI copy, human ${kind}`, async ({ obsidian }, testInfo) => {
      const s = await bothIdle(obsidian, testInfo, `N AI copy, human ${kind}`, { humanRoutine })
      await s.go(async () => {
        await s.duplicate(await s.find(AI, "idle"), AI)
        await s.say("2 AI duplicated")
        await s.remove("3 deleted", await s.find(AI, "idle", true))
        await tellAfter(s, "3 deleted")
      })
    })

    test(`N AI original by right click, human ${kind}`, async ({ obsidian }, testInfo) => {
      const s = await bothIdle(obsidian, testInfo, `N AI right click, human ${kind}`, { humanRoutine })
      await s.go(async () => {
        await s.removeByRightClick("3 deleted", await s.find(AI, "idle"))
        await tellAfter(s, "3 deleted")
      })
    })
  }
})

test.describe("M: neither row has been started, the human row is deleted", () => {
  for (const [kind, humanRoutine] of KINDS) {
    test(`M human original, human ${kind}`, async ({ obsidian }, testInfo) => {
      const s = await bothIdle(obsidian, testInfo, `M human original, human ${kind}`, { humanRoutine })
      await s.go(async () => {
        await s.remove("3 deleted", await s.find(HUMAN, "idle"))
        await tellAfter(s, "3 deleted")
      })
    })
  }

  test("M human copy, human not a routine", async ({ obsidian }, testInfo) => {
    const s = await bothIdle(obsidian, testInfo, "M human copy, human not a routine")
    await s.go(async () => {
      await s.duplicate(await s.find(HUMAN, "idle"), HUMAN)
      await s.say("2 human duplicated")
      await s.remove("3 deleted", await s.find(HUMAN, "idle", true))
      await tellAfter(s, "3 deleted")
    })
  })
})

test.describe("K: the pair has been started, the AI row is deleted", () => {
  for (const [kind, humanRoutine] of KINDS) {
    test(`K both done, human ${kind}`, async ({ obsidian }, testInfo) => {
      const s = await bothDone(obsidian, testInfo, `K both done, human ${kind}`, { humanRoutine })
      await s.go(async () => {
        await s.remove("3 deleted", await s.find(AI, "done"))
        await tellAfter(s, "3 deleted")
      })
    })
  }

  test("K both running, human not a routine", async ({ obsidian }, testInfo) => {
    const s = await bothRunning(obsidian, testInfo, "K both running, human not a routine")
    await s.go(async () => {
      await s.remove("3 deleted", await s.find(AI, "running"))
      await tellAfter(s, "3 deleted")
    })
  })
})

/** Some work of the day is on record, then the not-started AI row is deleted with a backup due. */
async function aiDeletedWithBackup(obsidian: Obsidian, testInfo: TestInfo, name: string, ai: AiNote = {}): Promise<Scene> {
  const s = await bothIdle(obsidian, testInfo, name, ai)
  await s.play(await s.find(LATER, "idle"))
  await s.page.waitForTimeout(1_500)
  await s.play(await s.find(LATER, "running"))
  await s.find(LATER, "done")
  await s.say("2 another task done")
  await s.backupHours(0.0003)
  await s.page.waitForTimeout(1_500)
  await s.remove("3 deleted", await s.find(AI, "idle"))
  await s.page.waitForTimeout(500)
  await s.backupHours(2)
  await s.say("3 deleted")
  await s.files("3 deleted")
  await s.backups("3 deleted")
  await s.whereNoteWent("3 deleted")
  return s
}

test.describe("R: what can be brought back after the not-started AI row was deleted", () => {
  test("R the note is put back from the trash first", async ({ obsidian }, testInfo) => {
    const s = await aiDeletedWithBackup(obsidian, testInfo, "R note first")
    await s.go(async () => {
      await s.putNoteBack("4 note put back")
      await s.openAgain()
      await s.say("5 opened again")
      await s.restoreFromAddTask("6 restored from add task")
      await s.restoreData("7 data restored")
    })
  })

  test("R restored from add task first", async ({ obsidian }, testInfo) => {
    const s = await aiDeletedWithBackup(obsidian, testInfo, "R add task first")
    await s.go(async () => {
      await s.restoreFromAddTask("4 restored from add task")
      await s.restoreData("5 data restored")
    })
  })

  test("R data restored first", async ({ obsidian }, testInfo) => {
    const s = await aiDeletedWithBackup(obsidian, testInfo, "R data first")
    await s.go(async () => {
      await s.restoreData("4 data restored")
      await s.putNoteBack("5 note put back")
      await s.openAgain()
      await s.say("6 opened again")
    })
  })

  test("R the human task is a routine", async ({ obsidian }, testInfo) => {
    const s = await aiDeletedWithBackup(obsidian, testInfo, "R human routine", { humanRoutine: true })
    await s.go(async () => {
      await s.reuseFromAddTask("4 added again")
      await s.openAgain()
      await s.say("5 opened again")
    })
  })
})
