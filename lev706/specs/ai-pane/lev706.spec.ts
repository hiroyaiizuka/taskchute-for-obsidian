import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, TASK_FOLDER, aiRuns, enableAiTasks, openTaskChute, rowState, showBoard, taskRow, todayKey } from "../../helpers/aiTask"
import { menuRow } from "../../helpers/aiLaunchMenu"
import { reply, writeFakeAgent, type FakeAgent, type FakeStep } from "../../helpers/fakeAgent"
import { NoonClock } from "../../helpers/noonClock"
import { readJsonFile } from "../../helpers/readJsonFile"
import { createNotes } from "../../helpers/vault"
import type { ObsidianSession } from "../../obsidian/launch"

// LEV-706: the same presses before and after the change, with pictures and a file of what was there.
// PIECE says what is expected: `base` is the tip of LEV-726, `fix` has the change.

const OUT = process.env.LEV706_OUT ?? "."
const PIECE = process.env.PIECE ?? "local"
const isFixed = PIECE === "fix"
const AI = `${TASK_FOLDER}/朝の下調べ.md`
const AI_ID = "tc-task-e2e-morning"
const HUMAN = `${TASK_FOLDER}/週報を書く.md`
/** Named otherwise than its title, which is what the list shows and the AI is linked to. */
const HUMAN_WITH_TITLE = `${TASK_FOLDER}/週報-2026.md`
const GOAL = "Goals/講座を公開する.md"

/** What ▶ said before the change, whatever the reason. */
const BEFORE = "「朝の下調べ」は始めていません。前の日の会話が開いたままです。終わっていたら × で閉じて、もう一度 ▶ を押してください。"
const NEEDED = {
  working: "「朝の下調べ」は始めていません。前の日の AI がまだ動いています。終わってから、もう一度 ▶ を押してください。",
  asking: "「朝の下調べ」は始めていません。前の日の会話が答えを待っています。答えるか × で閉じてから、もう一度 ▶ を押してください。",
  unsent: "「朝の下調べ」は始めていません。前の日の会話に、まだ送っていない文があります。× で閉じると、その文は送られません。",
  human: "「朝の下調べ」は始めていません。前の日の「週報を書く」がまだ計測中です。前の日の一覧で ■ を押すと、両方の計測が終わります。",
}
const HELD = "「朝の下調べ」は、前の会話が開いたままなので、今日の分をまだ始めていません。前の会話を × で閉じると、1分以内に始まります。"
const HELD_WORKING =
  "「朝の下調べ」は、前の日の AI がまだ動いているので、今日の分をまだ始めていません。返事が最後まで終わるか、会話を × で閉じると、1分以内に始まります。"

test.use({ language: "ja" })

interface Entry {
  taskPath: string
  startTime: string
  stopTime: string
  durationSec: number
}

class Scene {
  private readonly seen: unknown[] = []
  private readonly clock = new NoonClock()
  firstDay = ""
  /** The task the pictures and the numbers are about. */
  task = AI

  constructor(
    private readonly obsidian: ObsidianSession,
    private readonly agent: FakeAgent,
    private readonly name: string,
  ) {}

  /** Another window after Obsidian was opened again. */
  get page(): Page {
    return this.obsidian.page
  }

  /** The last message the fake AI was sent. */
  get lastAsked(): string {
    return this.agent.messages().at(-1) ?? ""
  }

  get asked(): number {
    return this.agent.messages().length
  }

  async setUp({ startTime = "", human = "" } = {}): Promise<void> {
    const { page } = this
    await page.setViewportSize({ width: 1360, height: 820 })
    await this.clock.set(page)
    await enableAiTasks(page, this.agent.cli)
    this.firstDay = await todayKey(page)
    const daily = ["tags: [task]", "isRoutine: true", "routine_type: daily", "routine_interval: 1", "routine_enabled: true", `routine_start: "${this.firstDay}"`]
    const time = startTime ? [`scheduled_time: "${startTime}"`] : []
    const link = human ? ["obsidian_sync:", "  enabled: true", '  taskTitle: "週報を書く"', "  matchType: exact"] : []
    await createNotes(page, {
      [AI]: ["---", ...daily, `taskId: ${AI_ID}`, ...time, "ai_task: true", "ai_task_host: claude", ...link, "---", "", "## Prompt", "", "今日の材料を集めてください。", ""].join("\n"),
      ...(human ? { [human]: ["---", ...daily, ...(human === HUMAN ? [] : ['title: "週報を書く"']), "---", ""].join("\n") } : {}),
    })
    if (human) await showBoard(page, "human")
    await openTaskChute(page)
  }

  /** A conversation about a goal, started from the goal tree; its note becomes a daily routine with a start time. */
  async startGoalSession(startTime: string): Promise<void> {
    const { page } = this
    await page.setViewportSize({ width: 1360, height: 820 })
    await this.clock.set(page)
    await enableAiTasks(page, this.agent.cli)
    this.firstDay = await todayKey(page)
    await page.evaluate((id) => {
      const { settings } = window.app.plugins.plugins[id] as { settings: Record<string, unknown> }
      settings.goalFeatureEnabled = true
      settings.goalsFolder = "Goals"
      settings.goalTreeFilter = { states: ["todo", "in-progress", "done"], due: [], kind: [] }
    }, PLUGIN_ID)
    await createNotes(page, { [GOAL]: "---\nstatus: in-progress\n---\n" })
    await openTaskChute(page)
    await page.locator('.taskchute-view-root [data-screen="tree"]').click()
    const row = page.locator(`.goal-tree__item[data-goal-path="${GOAL}"] > .goal-tree__row`)
    await row.hover()
    await row.locator(".goal-tree__ai").click()
    await menuRow(page, "壁打ち").click()
    // Off until its CLI is found.
    await expect(menuRow(page, "Claude Code")).not.toHaveClass(/is-disabled/)
    await menuRow(page, "Claude Code").click()
    await expect.poll(async () => (await aiRuns(page)).length, { timeout: 30_000 }).toBe(1)
    this.task = (await aiRuns(page))[0].taskPath
    await this.replied("材料は3つあります。")

    // What "make it a routine" writes in the list (RoutineController.setRoutineTaskWithDetails).
    await page.evaluate(async ([task, start, time]) => {
      const app = window.app as unknown as {
        vault: { getAbstractFileByPath(path: string): unknown }
        fileManager: { processFrontMatter(file: unknown, change: (note: Record<string, unknown>) => void): Promise<void> }
      }
      await app.fileManager.processFrontMatter(app.vault.getAbstractFileByPath(task), (note) => {
        delete note.target_date
        Object.assign(note, {
          isRoutine: true, routine_type: "daily", routine_enabled: true, routine_interval: 1, routine_start: start, scheduled_time: time,
        })
      })
    }, [this.task, this.firstDay, startTime] as const)
    await expect.poll(() => this.note()).toMatchObject({ ai_task: true, ai_task_session: true, isRoutine: true, scheduled_time: startTime })
    await openTaskChute(page)
  }

  /** What the task's edit dialog writes for a prompt: the lines between the markers of the note (AiTaskEditService). */
  async writePrompt(prompt: string): Promise<void> {
    const written = await this.page.evaluate(([task, text]) => {
      const [start, end] = ["<!-- taskchute-ai-prompt:start -->\n", "<!-- taskchute-ai-prompt:end -->"]
      const app = window.app as unknown as {
        vault: { getAbstractFileByPath(path: string): unknown; process(file: unknown, change: (note: string) => string): Promise<string> }
      }
      return app.vault.process(app.vault.getAbstractFileByPath(task), (note) =>
        `${note.slice(0, note.indexOf(start) + start.length)}${text}\n${note.slice(note.indexOf(end))}`)
    }, [this.task, prompt] as const)
    expect(written).toContain(`prompt:start -->\n${prompt}\n<!-- taskchute-ai-prompt:end`)
    expect(written).toContain("ai_task_session: true")
  }

  /** The properties of the task's note, as Obsidian has read them. */
  private note = () => this.page.evaluate((task) => {
    const app = window.app as unknown as { metadataCache: { getCache(path: string): { frontmatter?: Record<string, unknown> } | null } }
    return app.metadataCache.getCache(task)?.frontmatter ?? {}
  }, this.task)

  press = (task = AI) => taskRow(this.page, task).locator(".play-stop-button").click()

  /** The scheduler looks every minute, and when the window gets focus. */
  check = () => this.page.evaluate(() => window.dispatchEvent(new Event("focus")))

  /** The clock goes on a day; the arrow takes the list there, as a person does in the morning. */
  async nextDay(): Promise<void> {
    await this.clock.set(this.page, { days: 1 })
    await this.arrow("next")
  }

  wait = (days: number, minutes: number) => this.clock.set(this.page, { days, minutes })

  arrow = (to: "before" | "next") => {
    const arrows = this.page.locator(".taskchute-view-root .date-nav-arrow")
    return (to === "next" ? arrows.last() : arrows.first()).click()
  }

  /** Obsidian is closed and opened again, `days` after the first one. */
  async reopen(days: number): Promise<void> {
    await this.obsidian.reopen()
    const { page } = this
    await page.setViewportSize({ width: 1360, height: 820 })
    await this.clock.set(page, { days })
    await enableAiTasks(page, this.agent.cli)
    // A list that was open is of the day the real clock says.
    await page.evaluate(() => window.app.workspace.detachLeavesOfType("taskchute-view"))
    await openTaskChute(page)
  }

  async openChat(): Promise<void> {
    const { page } = this
    await page.evaluate((id) => window.app.commands.executeCommandById(id), `${PLUGIN_ID}:open-session-history`)
    await page.locator(".ai-chat__row[data-run]", { hasText: "朝の下調べ" }).click()
    await this.replied("材料は3つあります。")
  }

  replied = (text: string) => expect(this.page.locator(".ai-chat__reply").last()).toContainText(text, { timeout: 20_000 })

  async say(text: string): Promise<void> {
    await this.page.locator(".ai-chat__input").fill(text)
    await this.page.locator(".ai-chat__input").press("Enter")
  }

  /** Only what the next press says is to be in its picture. */
  noticesGone = () => expect(this.page.locator(".notice")).toHaveCount(0, { timeout: 15_000 })

  async timers(): Promise<string[]> {
    const file = path.join(this.obsidian.vaultDir, "TaskChute", "Logs", "running-task.json")
    const timers = fs.existsSync(file) ? await readJsonFile<{ date: string; taskPath: string }[]>(file) : []
    return timers.map(({ date, taskPath }) => `${path.basename(taskPath, ".md")} ${date}`).sort()
  }

  /** What the log has of the AI task on the first day. */
  async logged(): Promise<Entry[]> {
    const file = path.join(this.obsidian.vaultDir, "TaskChute", "Logs", `${this.firstDay.slice(0, 7)}-tasks.json`)
    if (!fs.existsSync(file)) return []
    const { taskExecutions } = await readJsonFile<{ taskExecutions?: Record<string, Entry[]> }>(file)
    return (taskExecutions?.[this.firstDay] ?? [])
      .filter(({ taskPath }) => taskPath === this.task)
      .map(({ taskPath, startTime, stopTime, durationSec }) => ({ taskPath, startTime, stopTime, durationSec }))
  }

  /** `start-ai`, as another program sends it, and its answer. */
  async startAi(requestId: string): Promise<{ ok: boolean; reason?: string; aiRunning?: boolean; runs: unknown[] }> {
    await this.page.evaluate(
      (params) => (window as unknown as { OBS_ACT(params: Record<string, string>): void }).OBS_ACT(params),
      { action: "taskchute", op: "start-ai", taskId: AI_ID, requestId },
    )
    const file = path.join(this.obsidian.vaultDir, "TaskChute", "Logs", "ai-requests", `${requestId}.json`)
    await expect.poll(() => fs.existsSync(file), { timeout: 30_000 }).toBe(true)
    return readJsonFile(file)
  }

  /** A notice slides in from the right: wait until all of its text is on screen. */
  private async noticesAtRest(): Promise<void> {
    await expect.poll(() => this.page.locator(".notice").evaluateAll((notices) => notices.filter((notice) => {
      const { left, right } = notice.getBoundingClientRect()
      return left < 0 || right > window.innerWidth || notice.scrollWidth > notice.clientWidth + 1 || notice.scrollHeight > notice.clientHeight + 1
    }).length)).toBe(0)
  }

  /** Whether something, a notice for one, lies over the × of the chat in front. */
  private async isCloseCovered(): Promise<boolean | null> {
    const close = this.page.locator(".ai-chat__open-tab.is-active .ai-chat__open-tab-close")
    if (await close.count() === 0) return null
    return close.first().evaluate((button) => {
      const { x, y, width, height } = button.getBoundingClientRect()
      return !button.contains(document.elementFromPoint(x + width / 2, y + height / 2))
    })
  }

  /** A picture, and the state at that moment in a file. */
  async look(step: string, more: Record<string, unknown> = {}) {
    const { page } = this
    await this.noticesAtRest()
    const picture = path.join(OUT, `${PIECE}-${this.name}-${this.seen.length + 1}-${step}`)
    await page.screenshot({ path: `${picture}.png` })
    const said = page.locator(".notice", { hasText: "いません" })
    if (await said.count() > 0) await said.first().screenshot({ path: `${picture}-notice.png` })
    const input = page.locator(".ai-chat__input")
    const now = {
      step,
      today: await todayKey(page),
      row: await rowState(taskRow(page, this.task)),
      timers: await this.timers(),
      logged: await this.logged(),
      runs: (await aiRuns(page)).map(({ status }) => status),
      /** Messages the fake AI was sent. */
      asked: this.asked,
      notices: await page.locator(".notice").allInnerTexts(),
      front: await page.locator(".ai-chat__open-tab.is-active").allInnerTexts(),
      written: await input.count() > 0 ? await input.first().inputValue() : null,
      isCloseCovered: await this.isCloseCovered(),
      ...more,
    }
    this.seen.push(now)
    fs.writeFileSync(path.join(OUT, `${PIECE}-${this.name}.json`), JSON.stringify(this.seen, null, 2))
    return now
  }
}

const DONE = [reply("材料は3つあります。")]

test("a-scheduled", async ({ obsidian, home }) => {
  test.setTimeout(150_000)
  const scene = new Scene(obsidian, writeFakeAgent(home!, { turns: [DONE] }), "a-scheduled")
  await scene.setUp({ startTime: "00:00" })
  const { page } = scene
  await scene.check()
  await expect.poll(() => rowState(taskRow(page, AI)), { timeout: 20_000 }).toBe("running")
  await scene.openChat()
  await page.locator(".ai-chat__input").fill("2つ目の材料は")
  await scene.noticesGone()
  const first = await scene.look("day-1")
  expect(first).toMatchObject({ asked: 1, timers: [`朝の下調べ ${scene.firstDay}`], logged: [] })

  await scene.nextDay()
  await scene.check()
  if (isFixed) await expect.poll(() => scene.asked, { timeout: 20_000 }).toBe(2)
  await page.waitForTimeout(5_000)
  await scene.check()
  await page.waitForTimeout(1_000)
  const second = await scene.look("day-2")
  expect(second.written).toBe("2つ目の材料は")
  expect(second.notices.join()).not.toContain("いません")
  await scene.arrow("before")
  await expect.poll(() => rowState(taskRow(page, AI))).toBe(isFixed ? "done" : "running")
  await scene.look("list-of-day-1")
  if (isFixed) {
    expect(second).toMatchObject({ row: "running", asked: 2, timers: [`朝の下調べ ${second.today}`] })
    expect(second.logged).toHaveLength(1)
    expect(second.logged[0].durationSec).toBeLessThan(10 * 60)
  } else {
    expect(second).toMatchObject({ row: "idle", asked: 1, timers: first.timers, logged: [] })
  }
})

test("b-gone-on-with", async ({ obsidian, home }) => {
  test.setTimeout(240_000)
  const scene = new Scene(obsidian, writeFakeAgent(home!, { turns: [DONE, [reply("続きもまとめました。")]] }), "b-gone-on-with")
  await scene.setUp({ startTime: "12:30" })
  await scene.press()
  await scene.replied("材料は3つあります。")

  await scene.reopen(1)
  await scene.openChat()
  await scene.say("続けて")
  await scene.replied("続きもまとめました。")
  await expect.poll(async () => (await aiRuns(scene.page)).map(({ status }) => status)).toEqual(["running"])
  await scene.noticesGone()
  const before = await scene.look("gone-on-with")
  expect(before).toMatchObject({ row: "idle", asked: 2, timers: [`朝の下調べ ${scene.firstDay}`] })

  const { page } = scene
  await scene.wait(1, 40)
  await scene.check()
  if (isFixed) await expect(page.locator(".notice")).toHaveCount(1)
  await page.waitForTimeout(3_000)
  await scene.check()
  await page.waitForTimeout(3_000)
  const held = await scene.look("start-time")
  expect(held).toMatchObject({ row: "idle", asked: 2, timers: before.timers, logged: [], notices: isFixed ? [HELD] : [] })

  // Someone who has read it presses the notice away, in case it lies over the ×.
  if (isFixed) await page.locator(".notice").click()
  await scene.noticesGone()
  await page.locator(".ai-chat__open-tab.is-active .ai-chat__open-tab-close").click()
  await page.locator(".taskchute-confirm-modal").getByRole("button", { name: "止めて閉じる" }).click()
  await expect.poll(async () => (await scene.timers()).filter((timer) => timer.endsWith(scene.firstDay))).toEqual([])
  // Without a focus: the check of every minute.
  const closed = Date.now()
  if (isFixed) await expect.poll(() => scene.asked, { timeout: 75_000 }).toBe(3)
  else await page.waitForTimeout(65_000)
  const later = await scene.look("closed", { secondsAfterClosing: Math.round((Date.now() - closed) / 1000) })
  expect(later).toMatchObject(isFixed ? { asked: 3, timers: [`朝の下調べ ${later.today}`] } : { row: "idle", asked: 2, timers: [] })
  // Pressed away before, and hidden once more as the AI of the new day started.
  expect(later.notices.join()).not.toContain("いません")
  await expect.poll(() => rowState(taskRow(page, AI))).toBe(isFixed ? "running" : "idle")
})

test("b-replying", async ({ obsidian, home }) => {
  test.setTimeout(240_000)
  // The fake writes on for a minute of the real clock, over the change of the day.
  const turn: FakeStep[] = [reply("材料は3つあります。"), { waitMs: 60_000 }, reply("まとめ終わりました。")]
  const scene = new Scene(obsidian, writeFakeAgent(home!, { turns: [turn] }), "b-replying")
  await scene.setUp({ startTime: "00:00" })
  const { page } = scene
  await scene.check()
  await expect.poll(() => rowState(taskRow(page, AI)), { timeout: 20_000 }).toBe("running")
  await scene.openChat()
  await scene.noticesGone()
  await scene.nextDay()
  await scene.check()
  if (isFixed) await expect(page.locator(".notice")).toHaveCount(1)
  await page.waitForTimeout(2_000)
  const held = await scene.look("start-time")
  await expect(page.locator(".ai-chat__reply").last()).not.toContainText("まとめ終わりました。")
  expect(held).toMatchObject({ row: "idle", asked: 1, timers: [`朝の下調べ ${scene.firstDay}`], logged: [], notices: isFixed ? [HELD_WORKING] : [] })

  await expect(page.locator(".ai-chat__reply").last()).toContainText("まとめ終わりました。", { timeout: 80_000 })
  await page.waitForTimeout(1_000)
  await scene.check()
  if (isFixed) await expect.poll(() => scene.asked, { timeout: 20_000 }).toBe(2)
  await page.waitForTimeout(3_000)
  // Nobody pressed the notice.
  const later = await scene.look("reply-over")
  expect(later.notices.join()).not.toContain("いません")
  if (isFixed) {
    expect(later).toMatchObject({ row: "running", asked: 2, timers: [`朝の下調べ ${later.today}`] })
    expect(later.logged).toHaveLength(1)
  } else {
    expect(later).toMatchObject({ row: "idle", asked: 1, timers: held.timers, logged: [] })
  }
})

// The same before and after the change: the chat that is open goes on at the start time, and no AI starts.
test("b-session", async ({ obsidian, home }) => {
  test.setTimeout(150_000)
  const scene = new Scene(obsidian, writeFakeAgent(home!, { turns: [DONE] }), "b-session")
  await scene.startGoalSession("12:30")
  const { page } = scene
  const timers = [`${path.basename(scene.task, ".md")} ${scene.firstDay}`]
  const front = page.locator(".ai-chat__open-tab.is-active")
  await expect.poll(() => rowState(taskRow(page, scene.task)), { timeout: 20_000 }).toBe("running")
  await expect(front).toHaveCount(1)
  const inFront = await front.allInnerTexts()
  expect(scene.asked).toBe(1)
  expect(await scene.timers()).toEqual(timers)

  await scene.nextDay()
  // On the list of the new day, so it is due.
  await expect.poll(() => rowState(taskRow(page, scene.task))).toBe("idle")
  await scene.noticesGone()
  await scene.wait(1, 40)
  await scene.check()
  await page.waitForTimeout(5_000)
  await scene.check()
  await page.waitForTimeout(3_000)
  const later = await scene.look("start-time")
  expect(later).toMatchObject({ row: "idle", asked: 1, timers, logged: [], runs: ["running"], notices: [], front: inFront })
  await expect(page.locator(".ai-chat__reply").last()).toContainText("材料は3つあります。")
})

// The same before and after the change: with its chat closed, the prompt that was written into the note starts.
test("b-session-prompt", async ({ obsidian, home }) => {
  test.setTimeout(150_000)
  const prompt = "公開までの予定を書いてください。"
  const scene = new Scene(obsidian, writeFakeAgent(home!, { turns: [DONE] }), "b-session-prompt")
  await scene.startGoalSession("12:30")
  const { page } = scene
  const name = path.basename(scene.task, ".md")
  await scene.writePrompt(prompt)
  await expect.poll(() => rowState(taskRow(page, scene.task)), { timeout: 20_000 }).toBe("running")
  expect(scene.asked).toBe(1)
  expect(scene.lastAsked).not.toContain(prompt)
  await page.locator(".ai-chat__open-tab.is-active .ai-chat__open-tab-close").click()
  await page.locator(".taskchute-confirm-modal").getByRole("button", { name: "止めて閉じる" }).click()
  await expect.poll(() => scene.timers()).toEqual([])

  await scene.nextDay()
  await expect.poll(() => rowState(taskRow(page, scene.task))).toBe("idle")
  await scene.noticesGone()
  await scene.wait(1, 40)
  await scene.check()
  await expect.poll(() => scene.asked, { timeout: 20_000 }).toBe(2)
  await page.waitForTimeout(3_000)
  await scene.check()
  await page.waitForTimeout(3_000)
  const later = await scene.look("start-time", { lastAsked: scene.lastAsked })
  expect(later).toMatchObject({ row: "running", asked: 2, timers: [`${name} ${later.today}`] })
  expect(later.runs.filter((status) => status === "running")).toHaveLength(1)
  expect(later.logged).toHaveLength(1)
  expect(later.notices.join()).not.toContain("いません")
  expect(scene.lastAsked).toContain(prompt)
})

const LEFT: [name: string, turn: FakeStep[], said: string | null][] = [
  ["c-replied", DONE, null],
  ["c-replying", [reply("材料は3つあります。"), "until-stopped"], NEEDED.working],
  ["c-asking", [reply("材料は3つあります。"), { ask: "メモに書き込む" }], NEEDED.asking],
  ["c-unsent", [reply("材料は3つあります。"), "until-stopped"], NEEDED.unsent],
  ["c-human", DONE, NEEDED.human],
  ["c-human-title", DONE, NEEDED.human],
]

for (const [name, turn, said] of LEFT) {
  test(name, async ({ obsidian, home }) => {
    test.setTimeout(150_000)
    const scene = new Scene(obsidian, writeFakeAgent(home!, { turns: [turn] }), name)
    const human = { "c-human": HUMAN, "c-human-title": HUMAN_WITH_TITLE }[name] ?? ""
    await scene.setUp({ human })
    const { page } = scene
    await scene.press(human || AI)
    await scene.replied("材料は3つあります。")
    await expect.poll(async () => (await scene.timers()).length).toBe(human ? 2 : 1)
    if (name === "c-unsent") {
      await scene.say("4つ目も探して")
      await expect(page.locator(".ai-chat__queued-text")).toHaveText("4つ目も探して")
      await page.locator(".ai-chat__send").click()
      await expect(page.locator(".ai-chat__working")).toHaveCount(0)
    }
    // Not on screen, to see whether the press brings it back.
    await page.locator(".ai-chat__back").click()
    if (human) await showBoard(page, "ai")
    await scene.nextDay()
    await expect.poll(() => rowState(taskRow(page, AI))).toBe("idle")
    await scene.noticesGone()
    const before = await scene.look("before")
    expect(before.asked).toBe(1)

    await scene.press()
    await expect(page.locator(".notice").first()).toBeVisible()
    if (isFixed && said === null) await expect.poll(() => scene.asked, { timeout: 20_000 }).toBe(2)
    const pressed = await scene.look("pressed")
    await page.waitForTimeout(3_000)
    const later = await scene.look("3s-later")
    if (isFixed && said === null) {
      expect(pressed.notices.join()).not.toContain("いません")
      expect(later).toMatchObject({ row: "running", asked: 2, timers: [`朝の下調べ ${later.today}`] })
      expect(later.logged).toHaveLength(1)
      expect(later.logged[0].durationSec).toBeLessThan(10 * 60)
    } else {
      expect(pressed.notices).toEqual([isFixed ? said : BEFORE])
      expect(later).toMatchObject({ row: "idle", asked: 1, timers: before.timers, logged: [] })
      await expect(page.locator(".ai-chat__reply")).toBeVisible()
    }
  })
}

test("d-start-ai", async ({ obsidian, home }) => {
  test.setTimeout(150_000)
  const scene = new Scene(obsidian, writeFakeAgent(home!, { turns: [DONE, [reply("続きもまとめました。")]] }), "d-start-ai")
  await scene.setUp()
  await scene.press()
  await scene.replied("材料は3つあります。")
  const atWork = await scene.startAi("e2e-at-work")
  expect(atWork).toMatchObject({ ok: true, reason: "already_running" })
  expect(atWork.runs).toHaveLength(1)
  expect(atWork).not.toHaveProperty("aiRunning")
  await scene.look("at-work", { answer: atWork })

  await scene.reopen(0)
  await expect.poll(() => rowState(taskRow(scene.page, AI)), { timeout: 20_000 }).toBe("running")
  const left = await scene.startAi("e2e-opened-again")
  await scene.look("opened-again", { answer: left })
  expect(left).toMatchObject({ ok: true, reason: "already_running", runs: [] })
  if (isFixed) expect(left.aiRunning).toBe(false)
  else expect(left).not.toHaveProperty("aiRunning")

  await scene.openChat()
  await scene.say("続けて")
  await scene.replied("続きもまとめました。")
  const goneOn = await scene.startAi("e2e-gone-on-with")
  await scene.look("gone-on-with", { answer: goneOn })
  expect(goneOn).toMatchObject({ ok: true, reason: "already_running" })
  expect(goneOn.runs).toHaveLength(1)
  expect(goneOn).not.toHaveProperty("aiRunning")
})
