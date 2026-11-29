import type { Page } from "@playwright/test"
import { TASK_FOLDER, aiRuns, enableAiTasks, openTaskChute, rowState, taskRow } from "../../helpers/aiTask"
import { expect, test } from "../fixtures"
import { FAKE_CLAUDE_BANNER, createNotes, waitForTerminalOutput, writeSwitchableFakeClaude } from "../helpers"

// LEV-338: the ⚡ actions of a task run when the user starts it. Follows the
// issue's acceptance list: set them from the ⚙ menu, the ⚡ on the row, the
// URL opening once, the AI task starting as today's run, and the AI task
// staying up after the human task stops.

const HUMAN = "朝会"
const AI = "議事録をまとめる"
const AI_TASK_ID = "tc-task-recording-minutes"
const MEETING_URL = "https://zoom.us/j/123456789"
const humanPath = `${TASK_FOLDER}/${HUMAN}.md`
const aiPath = `${TASK_FOLDER}/${AI}.md`

function localDateKey(offsetDays: number): string {
  const now = new Date()
  const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offsetDays)
  const pad = (n: number) => String(n).padStart(2, "0")
  return `${day.getFullYear()}-${pad(day.getMonth() + 1)}-${pad(day.getDate())}`
}

/**
 * window.open is replaced so that no browser or Zoom opens while recording.
 * Each URL it gets is listed in a small box at the top right, so the
 * viewer sees what would have opened. The page names this as faked.
 */
async function recordOpenedUrls(page: Page): Promise<void> {
  await page.evaluate(() => {
    const opened: string[] = []
    ;(window as unknown as { __openedUrls: string[] }).__openedUrls = opened
    const box = document.createElement("div")
    document.body.appendChild(box)
    Object.assign(box.style, {
      position: "fixed",
      right: "16px",
      top: "96px",
      zIndex: "10000",
      padding: "8px 12px",
      borderRadius: "8px",
      background: "rgba(20, 20, 28, 0.9)",
      color: "#fff",
      font: "13px/1.5 sans-serif",
      display: "none",
    })
    window.open = (url?: string | URL) => {
      opened.push(String(url))
      box.style.display = "block"
      box.textContent = `開いた URL（${opened.length} 回）: ${opened.join(", ")}`
      return null
    }
  })
}

async function openedUrls(page: Page): Promise<string[]> {
  return page.evaluate(() => (window as unknown as { __openedUrls: string[] }).__openedUrls)
}

async function frontmatterOf(page: Page, path: string): Promise<Record<string, unknown> | undefined> {
  return page.evaluate((p) => {
    const app = window.app as unknown as {
      metadataCache: { getCache(path: string): { frontmatter?: Record<string, unknown> } | null }
    }
    return app.metadataCache.getCache(p)?.frontmatter
  }, path)
}

test("task-actions", async ({ obsidian, recorder }, testInfo) => {
  const { page } = obsidian
  const today = localDateKey(0)
  const tomorrow = localDateKey(1)

  const fake = writeSwitchableFakeClaude(testInfo.outputPath("bin"))
  await enableAiTasks(page, fake.file, "terminal")
  await createNotes(page, {
    [humanPath]: ["---", "tags:", "  - task", `target_date: "${today}"`, "---", ""].join("\n"),
    // A one-off AI task planned for tomorrow, not a routine.
    [aiPath]: [
      "---",
      "tags:",
      "  - task",
      `taskId: ${AI_TASK_ID}`,
      `target_date: "${tomorrow}"`,
      "ai_task: true",
      "ai_task_host: claude",
      "---",
      "",
      "## Prompt",
      "",
      "朝会の議事録をまとめてください。",
      "",
    ].join("\n"),
  })
  await page.evaluate(() => {
    const workspace = window.app.workspace as unknown as { leftSplit?: { collapse?: () => void } }
    workspace.leftSplit?.collapse?.()
  })
  await openTaskChute(page)
  await recordOpenedUrls(page)

  const human = taskRow(page, humanPath)
  const ai = taskRow(page, aiPath)
  await expect.poll(() => rowState(human)).toBe("idle")
  await expect.poll(() => rowState(ai)).toBe("missing")

  await recorder.start("人間タスク「朝会」に、開始したときのアクションを付ける", {
    sub: "AI タスク「議事録をまとめる」は明日の予定で、今日の一覧にはない",
    say: "人間タスク「朝会」に、開始したときのアクションを付けます。AI タスク「議事録をまとめる」は明日の予定で、今日の一覧にはありません。",
  })

  await recorder.chapter("① ⚙ メニューの「⚡ アクション」を開く", { sub: "アクションの編集画面が開く" })
  await recorder.click(human.locator(".settings-task-button"))
  const menuItem = page.locator(".task-settings-tooltip .tooltip-item", { hasText: "アクション" })
  await menuItem.waitFor()
  await recorder.pause(500)
  await recorder.click(menuItem)
  const modal = page.locator(".modal.task-actions-modal")
  await expect(modal).toBeVisible()

  await recorder.chapter("② 「URL を開く」を足して、Zoom の URL を入れる", { sub: "1 つ目のアクション" })
  await recorder.click(modal.locator(".task-actions-add"))
  const firstRow = modal.locator(".task-actions-row").nth(0)
  await recorder.click(firstRow.locator(".task-actions-url"))
  await firstRow.locator(".task-actions-url").pressSequentially(MEETING_URL, { delay: 25 })
  await expect(firstRow.locator(".task-actions-url")).toHaveValue(MEETING_URL)

  await recorder.chapter("③ 「AI タスクを起動」を足して、「議事録をまとめる」を選ぶ", { sub: "2 つ目のアクション" })
  await recorder.click(modal.locator(".task-actions-add"))
  const secondRow = modal.locator(".task-actions-row").nth(1)
  await recorder.hover(secondRow.locator(".task-actions-type"))
  await secondRow.locator(".task-actions-type").selectOption("run_ai_task")
  const aiSelect = modal.locator(".task-actions-row").nth(1).locator(".task-actions-ai-task")
  await recorder.hover(aiSelect)
  await aiSelect.selectOption(AI_TASK_ID)
  await expect(aiSelect).toHaveValue(AI_TASK_ID)
  await recorder.pause(800)

  await recorder.chapter("④ 保存する", { sub: "朝会の行に ⚡ が出る" })
  await recorder.click(modal.getByRole("button", { name: "保存" }))
  await expect(modal).toHaveCount(0)
  await expect
    .poll(async () => (await frontmatterOf(page, humanPath))?.["task_actions"])
    .toEqual([
      { type: "open_url", url: MEETING_URL },
      { type: "run_ai_task", taskId: AI_TASK_ID },
    ])
  await expect(human.locator(".task-actions-badge")).toBeVisible()
  await recorder.hover(human.locator(".task-actions-badge"))

  await recorder.chapter("⑤ ▶ で朝会を開始する", {
    sub: "URL が 1 回開き、AI タスクが今日に移って実行中になる",
    say: "再生ボタンで朝会を開始します。URL が 1 回開き、明日の予定だった AI タスクが今日に移って、実行中になります。",
  })
  await recorder.click(human.locator(".play-stop-button"))
  await expect.poll(() => rowState(human)).toBe("running")
  await expect.poll(() => rowState(ai)).toBe("running")
  await expect.poll(() => openedUrls(page)).toEqual([MEETING_URL])
  await expect.poll(async () => (await frontmatterOf(page, aiPath))?.["target_date"]).toBe(today)
  await waitForTerminalOutput(page, aiPath, FAKE_CLAUDE_BANNER)
  await expect.poll(() => aiRuns(page)).toEqual([{ taskPath: aiPath, status: "running" }])

  await recorder.chapter("⑥ 朝会を停止する", {
    sub: "朝会は完了。AI タスクは止まらず、実行中のまま",
    say: "朝会を停止します。朝会は完了になりますが、AI タスクは止まらず、実行中のままです。起動するだけで、連動はしません。",
  })
  await recorder.click(human.locator(".play-stop-button"))
  await expect.poll(() => rowState(human)).toBe("done")
  await recorder.pause(1500)
  expect(await rowState(ai)).toBe("running")
  expect(await aiRuns(page)).toEqual([{ taskPath: aiPath, status: "running" }])
  expect(await openedUrls(page)).toEqual([MEETING_URL])
})
