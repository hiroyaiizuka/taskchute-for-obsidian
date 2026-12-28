import { type ChildProcess, spawn } from "node:child_process"
import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { TASK_FOLDER, aiRuns, enableAiTasks, openTaskChute, rowState, taskRow, todayKey } from "../../helpers/aiTask"
import { reply, writeFakeAgent, type FakeAgent } from "../../helpers/fakeAgent"
import { createNotes } from "../../helpers/vault"

// LEV-763, the pictures and the recordings for the pull request, taken on the
// plugin before and after the change. A vault of the test, sample texts and a
// stand-in for the AI; the screen is recorded as it is. Only on
// ci/lev-763-same-screen.

const TASK = `${TASK_FOLDER}/Draft the page.md`
const FIRST = "ページの下書きを書いて"
const BEFORE_STOP = "短くまとめて"
const AFTER_STOP = "表も付けて"
const HALF = "あと、見出しは"
const PROOF = process.env.PROOF!
const isAfter = path.basename(PROOF) === "after"

test.use({ language: "ja" })

const box = (page: Page) => page.locator(".ai-chat__input")
const send = (page: Page) => page.locator(".ai-chat__send")
const queued = async (page: Page) =>
  page.locator(".ai-chat__queued").evaluateAll((rows) =>
    rows.map((row) => `${row.querySelector(".ai-chat__queued-label")?.textContent}: ${row.querySelector(".ai-chat__queued-text")?.textContent}`),
  )
/** Long enough to be read in the recording. */
const look = (page: Page, ms = 1_500) => page.waitForTimeout(ms)

async function shoot(page: Page, name: string): Promise<void> {
  await look(page, 1_000)
  await page.locator(".ai-chat").first().screenshot({ path: path.join(PROOF, `${name}.png`) })
}

/** Records the window of Obsidian on the display until what is returned is called. */
async function record(page: Page, name: string): Promise<() => Promise<void>> {
  const at = await page.evaluate(() => ({ x: window.screenX, y: window.screenY, width: window.outerWidth, height: window.outerHeight }))
  const even = (value: number) => Math.floor(value / 2) * 2
  const input = `${process.env.DISPLAY}+${Math.max(0, at.x)},${Math.max(0, at.y)}`
  const ffmpeg: ChildProcess = spawn(
    "ffmpeg",
    [
      "-y", "-loglevel", "error", "-f", "x11grab", "-draw_mouse", "0", "-framerate", "10", "-video_size", `${even(at.width)}x${even(at.height)}`,
      "-i", input, "-c:v", "libx264", "-preset", "veryfast", "-crf", "26", "-pix_fmt", "yuv420p", "-movflags", "+faststart", path.join(PROOF, `${name}.mp4`),
    ],
    { stdio: ["pipe", "inherit", "inherit"] },
  )
  const ended = new Promise<number | null>((resolve) => ffmpeg.once("exit", resolve))
  await look(page, 1_000)
  return async () => {
    ffmpeg.stdin?.write("q")
    expect(await ended, "the recording").toBe(0)
  }
}

/** The task's AI was started and does not answer; one more message waits. */
async function startStuck(page: Page, home: string): Promise<FakeAgent> {
  const agent = writeFakeAgent(home, { startsWith: path.join(home, "never") })
  await enableAiTasks(page, agent.cli)
  await createNotes(page, {
    [TASK]: ["---", "tags: [task]", `target_date: "${await todayKey(page)}"`, "ai_task: true", "ai_task_host: claude", "---", "", "## Prompt", "", FIRST, ""].join("\n"),
  })
  await openTaskChute(page)
  await taskRow(page, TASK).locator(".play-stop-button").click()
  await expect(page.locator(".ai-chat__working")).toBeVisible({ timeout: 30_000 })
  return agent
}

async function say(page: Page, text: string): Promise<void> {
  await box(page).pressSequentially(text, { delay: 60 })
  await look(page, 500)
  await box(page).press("Enter")
}

async function stopTask(page: Page): Promise<void> {
  await taskRow(page, TASK).locator(".play-stop-button").click()
  await expect.poll(() => rowState(taskRow(page, TASK))).toBe("done")
  await expect.poll(async () => (await aiRuns(page)).length).toBe(0)
}

test("the way out before the change", async ({ obsidian, home }) => {
  test.skip(isAfter, "Only before the change")
  test.setTimeout(120_000)
  const { page } = obsidian
  await startStuck(page, home!)
  const stop = await record(page, "before")
  await say(page, BEFORE_STOP)
  await expect.poll(() => queued(page)).toEqual([`あとで送る: ${BEFORE_STOP}`])
  await expect(send(page)).toHaveAttribute("aria-label", "送信")
  await shoot(page, "starting")
  await look(page, 2_000)
  await stopTask(page)
  await expect(box(page)).toBeHidden()
  await look(page, 2_500)
  await stop()
  await shoot(page, "task-stopped")
})

test("stop, one more message, continue, and send now after the change", async ({ obsidian, home }) => {
  test.skip(!isAfter, "There is no Stop before the change")
  test.setTimeout(120_000)
  const { page } = obsidian
  const agent = await startStuck(page, home!)
  const stop = await record(page, "after")
  await say(page, BEFORE_STOP)
  await expect.poll(() => queued(page)).toEqual([`あとで送る: ${BEFORE_STOP}`])
  await expect(send(page)).toHaveAttribute("aria-label", "停止")
  await shoot(page, "starting")

  await send(page).click()
  await expect(page.locator(".ai-chat__card").getByRole("button", { name: "続ける", exact: true })).toBeVisible()
  await expect.poll(() => queued(page)).toEqual([`未送信: ${BEFORE_STOP}`])
  await shoot(page, "stopped")

  await say(page, AFTER_STOP)
  await box(page).pressSequentially(HALF, { delay: 60 })
  await expect.poll(() => queued(page)).toEqual([`未送信: ${BEFORE_STOP}`, `あとで送る: ${AFTER_STOP}`])
  await shoot(page, "sent-after-stop")
  expect(agent.messages()).toEqual([])

  // From its next start on, the AI answers.
  writeFakeAgent(home!, {
    turns: [
      [{ waitMs: 2_500 }, reply("下書きができました。")],
      [{ waitMs: 2_500 }, reply("表を付けました。")],
      [{ waitMs: 1_500 }, reply("短くまとめました。")],
    ],
  })
  await page.locator(".ai-chat__card").getByRole("button", { name: "続ける", exact: true }).click()
  await expect(page.locator(".ai-chat__user-text")).toHaveText([FIRST])
  await expect.poll(() => agent.messages(), { timeout: 20_000 }).toEqual([FIRST])
  await expect.poll(() => queued(page)).toEqual([`未送信: ${BEFORE_STOP}`, `あとで送る: ${AFTER_STOP}`])
  await expect(page.locator(".ai-chat__reply", { hasText: "表を付けました。" })).toBeVisible({ timeout: 20_000 })
  await expect(page.locator(".ai-chat__queue-send").getByRole("button", { name: "今すぐ送る" })).toBeVisible()
  // Nothing goes out by itself any more.
  await look(page, 3_000)
  expect(agent.messages()).toEqual([FIRST, AFTER_STOP])
  expect(await queued(page)).toEqual([`未送信: ${BEFORE_STOP}`])
  await expect(box(page)).toHaveValue(HALF)
  await shoot(page, "after-the-replies")

  await page.locator(".ai-chat__queue-send").getByRole("button", { name: "今すぐ送る" }).click()
  await expect(page.locator(".ai-chat__reply", { hasText: "短くまとめました。" })).toBeVisible({ timeout: 20_000 })
  await look(page, 2_000)
  await stop()
  expect(agent.messages()).toEqual([FIRST, AFTER_STOP, BEFORE_STOP])
  expect(await queued(page)).toEqual([])
  await expect(box(page)).toHaveValue(HALF)
})

test("the task is stopped after the change", async ({ obsidian, home }) => {
  test.skip(!isAfter, "Only after the change")
  const { page } = obsidian
  await startStuck(page, home!)
  await say(page, BEFORE_STOP)
  await stopTask(page)
  await expect(box(page)).toBeVisible()
  await expect.poll(() => queued(page)).toEqual([`未送信: ${BEFORE_STOP}`])
  await shoot(page, "task-stopped")
})
