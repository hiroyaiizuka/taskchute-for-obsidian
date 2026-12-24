import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { TASK_FOLDER, aiRuns, enableAiTasks, openTaskChute, rowState, showBoard, taskRow, todayKey } from "../../helpers/aiTask"
import { reply, writeFakeAgent, type FakeStep } from "../../helpers/fakeAgent"
import { readJsonFile } from "../../helpers/readJsonFile"
import { createNotes } from "../../helpers/vault"

// LEV-726: the same presses before and after the change, with pictures and a file of what was there.
// PIECE says what is expected: `base` only starts a timer, `fix` starts nothing and says so.

const OUT = process.env.LEV726_OUT ?? "."
const PIECE = process.env.PIECE ?? "local"
const isFixed = PIECE === "fix"
const AI = `${TASK_FOLDER}/朝の下調べ.md`
const HUMAN = `${TASK_FOLDER}/週報を書く.md`
const NOTICE = "「朝の下調べ」は始めていません。前の日の会話が開いたままです。終わっていたら × で閉じて、もう一度 ▶ を押してください。"

test.use({ language: "ja" })

class Scene {
  private readonly seen: unknown[] = []

  constructor(
    readonly page: Page,
    private readonly vaultDir: string,
    private readonly name: string,
    private readonly asked: () => number,
  ) {}

  async setUp(isLinked: boolean): Promise<void> {
    const { page } = this
    await page.setViewportSize({ width: 1360, height: 820 })
    const today = await todayKey(page)
    const daily = ["tags: [task]", "isRoutine: true", "routine_type: daily", "routine_interval: 1", "routine_enabled: true", `routine_start: "${today}"`]
    const link = isLinked ? ["obsidian_sync:", "  enabled: true", '  taskTitle: "週報を書く"', "  matchType: exact"] : []
    await createNotes(page, {
      [AI]: ["---", ...daily, "ai_task: true", "ai_task_host: claude", ...link, "---", "", "## Prompt", "", "今日の材料を集めてください。", ""].join("\n"),
      ...(isLinked ? { [HUMAN]: ["---", ...daily, "---", ""].join("\n") } : {}),
    })
    if (isLinked) await showBoard(page, "human")
    await openTaskChute(page)
  }

  press = (task = AI) => taskRow(this.page, task).locator(".play-stop-button").click()

  /** The clock on the wall goes on a day; the arrow takes the list there, as a person does in the morning. */
  async nextDay(task = AI): Promise<void> {
    const { page } = this
    const before = await todayKey(page)
    await page.evaluate(() => {
      const Real = window.Date
      const now = () => Real.now() + 24 * 60 * 60 * 1000
      window.Date = new Proxy(Real, {
        construct: (target, args: unknown[], newTarget) => Reflect.construct(target, args.length === 0 ? [now()] : args, newTarget) as Date,
        apply: () => new Real(now()).toString(),
        get: (target, key) => (key === "now" ? now : Reflect.get(target, key)) as unknown,
      })
    })
    expect(await todayKey(page)).not.toBe(before)
    await page.locator(".taskchute-view-root .date-nav-arrow").last().click()
    await expect.poll(() => rowState(taskRow(page, task))).toBe("idle")
    // Only what the press says is to be in its picture.
    await expect(page.locator(".notice")).toHaveCount(0, { timeout: 15_000 })
  }

  async timers(): Promise<string[]> {
    const file = path.join(this.vaultDir, "TaskChute", "Logs", "running-task.json")
    const timers = fs.existsSync(file) ? await readJsonFile<{ date: string; taskPath: string }[]>(file) : []
    return timers.map(({ date, taskPath }) => `${path.basename(taskPath, ".md")} ${date}`).sort()
  }

  /** A notice slides in from the right: wait until all of its text is on screen. */
  private async noticesAtRest(): Promise<void> {
    await expect.poll(() => this.page.locator(".notice").evaluateAll((notices) => notices.filter((notice) => {
      const { left, right } = notice.getBoundingClientRect()
      return left < 0 || right > window.innerWidth || notice.scrollWidth > notice.clientWidth + 1 || notice.scrollHeight > notice.clientHeight + 1
    }).length)).toBe(0)
  }

  /** Whether something, a notice for one, lies over the × of the chat in front. */
  async isCloseCovered(): Promise<boolean | null> {
    const close = this.page.locator(".ai-chat__open-tab.is-active .ai-chat__open-tab-close")
    if (await close.count() === 0) return null
    return close.first().evaluate((button) => {
      const { x, y, width, height } = button.getBoundingClientRect()
      return !button.contains(document.elementFromPoint(x + width / 2, y + height / 2))
    })
  }

  async look(step: string) {
    const { page } = this
    await this.noticesAtRest()
    const picture = path.join(OUT, `${PIECE}-${this.name}-${this.seen.length + 1}-${step}`)
    await page.screenshot({ path: `${picture}.png` })
    const said = page.locator(".notice", { hasText: NOTICE })
    if (await said.count() > 0) await said.first().screenshot({ path: `${picture}-notice.png` })
    const now = {
      step,
      today: await todayKey(page),
      rows: { ai: await rowState(taskRow(page, AI)), human: await rowState(taskRow(page, HUMAN)) },
      timers: await this.timers(),
      runs: (await aiRuns(page)).map(({ status }) => status),
      /** Messages the fake AI was sent. */
      asked: this.asked(),
      notices: await page.locator(".notice").allInnerTexts(),
      front: await page.locator(".ai-chat__open-tab.is-active").allInnerTexts(),
      isCloseCovered: await this.isCloseCovered(),
    }
    this.seen.push(now)
    fs.writeFileSync(path.join(OUT, `${PIECE}-${this.name}.json`), JSON.stringify(this.seen, null, 2))
    return now
  }

  /** The press and the seconds after it, picture by picture, for a GIF. */
  async film(press: () => Promise<void>): Promise<void> {
    const dir = path.join(OUT, "frames", `${PIECE}-${this.name}`)
    fs.mkdirSync(dir, { recursive: true })
    const began = Date.now()
    let count = 0
    const shoot = async () => {
      count += 1
      await this.page.screenshot({ path: path.join(dir, `${String(count).padStart(3, "0")}-${String(Date.now() - began).padStart(5, "0")}ms.png`) })
    }
    for (let i = 0; i < 4; i += 1) await shoot()
    await press()
    for (const pressed = Date.now(); Date.now() - pressed < 2_000; ) await shoot()
  }
}

const LEFT: [name: string, turn: FakeStep[]][] = [
  ["a-replied", [reply("材料は3つあります。")]],
  ["b-replying", [reply("材料を集めています。"), "until-stopped"]],
  ["c-asking", [reply("材料が集まりました。"), { ask: "メモに書き込む" }]],
]

for (const [name, turn] of LEFT) {
  test(name, async ({ obsidian, home }) => {
    test.setTimeout(150_000)
    const { page, vaultDir } = obsidian
    const agent = writeFakeAgent(home!, { turns: [turn] })
    await enableAiTasks(page, agent.cli)
    const scene = new Scene(page, vaultDir, name, () => agent.messages().length)
    await scene.setUp(false)
    await scene.press()
    await expect(page.locator(".ai-chat__reply")).toContainText("材料", { timeout: 20_000 })
    await scene.look("day-1")
    // Not on screen, to see whether the press brings it back.
    await page.locator(".ai-chat__back").click()
    await scene.nextDay()
    const before = await scene.look("before")
    expect(before.timers).toHaveLength(1)

    if (name === "a-replied") await scene.film(() => scene.press())
    else await scene.press()
    await expect(page.locator(".notice").first()).toBeVisible()
    const pressed = await scene.look("pressed")
    await page.waitForTimeout(5_000)
    const later = await scene.look("5s-later")
    expect(later.asked).toBe(1)
    if (!isFixed) {
      expect(pressed.notices).toEqual(["開始: 朝の下調べ"])
      expect(later.rows.ai).toBe("running")
      expect(later.timers).toHaveLength(2)
      return
    }
    expect(pressed.notices).toEqual([NOTICE])
    expect(later).toMatchObject({ rows: { ai: "idle" }, timers: before.timers, notices: [NOTICE] })
    await expect(page.locator(".ai-chat__reply")).toBeVisible()
    if (name !== "a-replied") return

    // Someone who has read it presses the notice away to get at the ×.
    await page.locator(".notice", { hasText: NOTICE }).click()
    await page.waitForTimeout(500)
    await scene.look("notice-pressed")
    await page.locator(".ai-chat__open-tab.is-active .ai-chat__open-tab-close").click()
    await page.locator(".taskchute-confirm-modal").waitFor()
    await scene.look("asks-before-closing")
    await page.locator(".taskchute-confirm-modal").getByRole("button", { name: "止めて閉じる" }).click()
    await expect.poll(() => scene.timers()).toEqual([])
    await scene.look("closed")
    await scene.press()
    await expect(page.locator(".ai-chat__reply")).toContainText("材料", { timeout: 20_000 })
    const again = await scene.look("started")
    expect(again).toMatchObject({ rows: { ai: "running" }, asked: 2, timers: [`朝の下調べ ${again.today}`] })
  })
}

test("d-linked", async ({ obsidian, home }) => {
  test.setTimeout(150_000)
  const { page, vaultDir } = obsidian
  const agent = writeFakeAgent(home!, { turns: [[reply("材料は3つあります。")]] })
  await enableAiTasks(page, agent.cli)
  const scene = new Scene(page, vaultDir, "d-linked", () => agent.messages().length)
  await scene.setUp(true)
  await scene.press(HUMAN)
  await expect(page.locator(".ai-chat__reply")).toContainText("材料", { timeout: 20_000 })
  await expect.poll(async () => (await scene.timers()).length).toBe(2)
  await scene.look("day-1")
  await page.locator(".ai-chat__back").click()
  await scene.nextDay(HUMAN)
  await scene.look("before")
  await scene.press(HUMAN)
  await expect(page.locator(".notice", { hasText: isFixed ? NOTICE : "開始: 朝の下調べ" })).toHaveCount(1)
  const pressed = await scene.look("pressed")
  await page.waitForTimeout(5_000)
  const later = await scene.look("5s-later")
  expect(later.rows.human).toBe("running")
  expect(later.asked).toBe(1)
  const today = later.timers.filter((timer) => timer.endsWith(later.today))
  expect(today).toEqual(isFixed ? [`週報を書く ${later.today}`] : [`朝の下調べ ${later.today}`, `週報を書く ${later.today}`])
  if (isFixed) {
    expect(pressed.notices).toEqual(["開始: 週報を書く", NOTICE])
    expect(later.notices).toEqual([NOTICE])
    await expect(page.locator(".ai-chat__reply")).toBeVisible()
  }
  await showBoard(page, "ai")
  await expect.poll(() => rowState(taskRow(page, AI))).toBe(isFixed ? "idle" : "running")
  await scene.look("ai-list")
})
