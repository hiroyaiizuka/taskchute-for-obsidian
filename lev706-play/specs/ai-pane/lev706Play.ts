import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { expect } from "../../fixtures"
import { TASK_FOLDER, aiRuns, openTaskChute, rowState, taskRow, todayKey } from "../../helpers/aiTask"
import { readJsonFile } from "../../helpers/readJsonFile"
import { createNotes } from "../../helpers/vault"

// LEV-706: ▶ on today's row while the AI of the day before is still open. Pictures, and a file of what was
// there. It judges only that the scene was reached: what ▶ does is written down, not asserted.

const OUT = process.env.LEV706_OUT ?? "."
const PIECE = process.env.PIECE ?? "local"
export const AI = `${TASK_FOLDER}/朝の下調べ.md`

interface Seen {
  step: string
  today: string
  row: string
  timers: string[]
  runs: string[]
  /** How many times the fake AI was started, or sent a message. */
  asked: number
  notices: string[]
  /** The chat or terminal tab in front, if any. */
  front: string[]
}

export class Scene {
  readonly seen: Seen[] = []

  constructor(
    readonly page: Page,
    private readonly vaultDir: string,
    private readonly name: string,
    private readonly asked: () => number,
  ) {}

  async setUp(): Promise<void> {
    const { page } = this
    await page.setViewportSize({ width: 1360, height: 820 })
    const today = await todayKey(page)
    await createNotes(page, {
      [AI]: [
        "---", "tags:", "  - task", "isRoutine: true", "routine_type: daily", "routine_interval: 1", "routine_enabled: true",
        `routine_start: "${today}"`, "ai_task: true", "ai_task_host: claude",
        "---", "", "## Prompt", "", "今日の材料を集めてください。", "",
      ].join("\n"),
    })
    await openTaskChute(page)
    await taskRow(page, AI).waitFor()
  }

  async press(): Promise<void> {
    await taskRow(this.page, AI).locator(".play-stop-button").click()
  }

  /** The clock on the wall goes on a day; the timers of the page stay as they are. */
  async nextDay(): Promise<void> {
    const { page } = this
    const before = await todayKey(page)
    await page.evaluate(() => {
      const Real = window.Date
      const ahead = 24 * 60 * 60 * 1000
      const now = () => Real.now() + ahead
      window.Date = new Proxy(Real, {
        construct: (target, args: unknown[], newTarget) =>
          Reflect.construct(target, args.length === 0 ? [now()] : args, newTarget) as Date,
        apply: () => new Real(now()).toString(),
        get: (target, key) => (key === "now" ? now : Reflect.get(target, key)) as unknown,
      })
    })
    expect(await todayKey(page)).not.toBe(before)
    // The list stays on the day it showed: the arrow goes to the new one, as a person does in the morning.
    await page.locator(".taskchute-view-root .date-nav-arrow").last().click()
    await expect.poll(() => rowState(taskRow(page, AI))).toBe("idle")
  }

  async look(step: string, { wait = 0, picture = true } = {}): Promise<Seen> {
    const { page } = this
    if (wait > 0) await page.waitForTimeout(wait)
    if (picture) await page.screenshot({ path: path.join(OUT, `${PIECE}-${this.name}-${this.seen.length + 1}-${step}.png`) })
    const file = path.join(this.vaultDir, "TaskChute", "Logs", "running-task.json")
    const timers = fs.existsSync(file) ? await readJsonFile<{ date: string; startTime: string }[]>(file) : []
    const now: Seen = {
      step,
      today: await todayKey(page),
      row: await rowState(taskRow(page, AI)),
      timers: timers.map(({ date, startTime }) => `${date} ${startTime}`),
      runs: (await aiRuns(page)).map(({ status }) => status),
      asked: this.asked(),
      notices: await page.locator(".notice").allInnerTexts(),
      front: await page.locator(".ai-chat__open-tab.is-active, .ai-run-pane [role=tab][aria-selected=true]").allInnerTexts(),
    }
    this.seen.push(now)
    fs.writeFileSync(path.join(OUT, `${PIECE}-${this.name}.json`), JSON.stringify(this.seen, null, 2))
    return now
  }

  /** Before ▶, right after it, five seconds later, and after ■. */
  async pressOnTheNextDay(): Promise<void> {
    await this.nextDay()
    const before = await this.look("before")
    await this.press()
    await this.look("at-once")
    const after = await this.look("5s-later", { wait: 5_000 })
    if (after.row === "running") {
      await this.press()
      await expect.poll(() => rowState(taskRow(this.page, AI))).toBe("done")
      await this.look("stopped", { wait: 500 })
    }
    expect(before.row).toBe("idle")
  }
}
