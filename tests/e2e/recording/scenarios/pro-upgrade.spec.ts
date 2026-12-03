import { PLUGIN_ID, TASK_FOLDER, openTaskChute, taskRow } from "../../helpers/aiTask"
import { expect, test } from "../fixtures"
import { createNotes } from "../helpers"

// LEV-432: without a license, AI entry points show "Pro へのアップグレードが
// 必要です" — the add-task modal, ⚙ "Change task type", and a closable note
// in the ⚡ Actions editor — and "AI と進める" / "AI と壁打ちする" on a goal (LEV-433), whose
// dialog's "ライセンスコードを入力" opens the license settings. Recorded
// without a license, on desktop.

const TASK = `${TASK_FOLDER}/記事を書く.md`

function localDateKey(): string {
  const now = new Date()
  const pad = (n: number) => String(n).padStart(2, "0")
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
}

test("pro-upgrade", async ({ obsidian, recorder }) => {
  const { page } = obsidian
  await page.evaluate((id) => {
    const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown> }
    plugin.settings.goalFeatureEnabled = true
    plugin.settings.goalsFolder = "TaskChute/Goals"
  }, PLUGIN_ID)
  await createNotes(page, {
    "TaskChute/Goals/講座をローンチする.md": ["---", "status: in-progress", "---", ""].join("\n"),
    [TASK]: ["---", "tags:", "  - task", `target_date: "${localDateKey()}"`, "---", ""].join("\n"),
  })
  await page.evaluate(() => {
    const workspace = window.app.workspace as unknown as { leftSplit?: { collapse?: () => void } }
    workspace.leftSplit?.collapse?.()
    // No browser opens while recording.
    window.open = () => null
  })
  await openTaskChute(page)
  const row = taskRow(page, TASK)
  await expect(row).toBeVisible()

  await recorder.start("ライセンスがない人に、AI 機能の入口で Pro を案内する", {
    sub: "Pro のライセンスは入れていない（デスクトップ）",
    say: "ライセンスがない人に、AI 機能の入口で、Pro を案内します。",
  })

  await recorder.chapter("① タスク追加で「AI タスク」を押す", {
    sub: "AI タスクには切りかわらず、Pro の案内が出る",
  })
  await recorder.click(page.locator(".taskchute-view-root .add-task-button"))
  const add = page.locator(".modal-container .modal").last()
  const ai = add.locator(".task-type-option--pro")
  await expect(ai).toBeVisible()
  await recorder.click(ai)
  const prompt = add.locator(".taskchute-pro-upgrade")
  await expect(prompt).toContainText("Pro へのアップグレードが必要です")
  await expect(add.locator(".ai-task-section")).toHaveCount(0)
  await recorder.hover(prompt.getByRole("button", { name: "Pro について見る" }))
  await recorder.pause(2500)
  await page.keyboard.press("Escape")
  await expect(prompt).toHaveCount(0)

  await recorder.chapter("② ⚙ の「タスクの種類を変更」を押す", {
    sub: "同じ案内が開く。「ライセンスコードを入力」で設定へ進める",
  })
  await recorder.click(row.locator(".settings-task-button"))
  const item = page.locator(".task-settings-tooltip .task-change-type-pro")
  await item.waitFor()
  await recorder.pause(500)
  await recorder.click(item)
  const dialog = page.locator(".modal.taskchute-pro-upgrade-modal")
  await expect(dialog.locator(".taskchute-pro-upgrade")).toBeVisible()
  await recorder.hover(dialog.getByRole("button", { name: "ライセンスコードを入力" }))
  await recorder.pause(2500)
  await page.keyboard.press("Escape")
  await expect(dialog).toHaveCount(0)

  await recorder.chapter("③ ⚡ アクションを開く", {
    sub: "閉じられるお知らせとして出る。✕ で閉じると、次からは出ない",
  })
  const openActions = async () => {
    await recorder.click(row.locator(".settings-task-button"))
    const menuItem = page.locator(".task-settings-tooltip .task-actions-menu-item")
    await menuItem.waitFor()
    await recorder.click(menuItem)
    const modal = page.locator(".modal.task-actions-modal")
    await expect(modal).toBeVisible()
    return modal
  }
  let actions = await openActions()
  const note = actions.locator(".taskchute-pro-upgrade.is-dismissible")
  await expect(note).toContainText("AI タスクを起動するには")
  await recorder.pause(2000)
  await recorder.click(note.locator(".taskchute-pro-upgrade__dismiss"))
  await expect(note).toHaveCount(0)
  await recorder.pause(800)
  await recorder.click(actions.getByRole("button", { name: "キャンセル" }))
  await recorder.caption("③ ⚡ アクションを開く", {
    sub: "開き直しても、お知らせは出ない",
    say: "開き直しても、お知らせは出ません。",
  })
  actions = await openActions()
  await expect(actions.locator(".taskchute-pro-upgrade")).toHaveCount(0)
  await recorder.pause(2000)

  await recorder.click(actions.getByRole("button", { name: "キャンセル" }))

  await recorder.chapter("④ ゴールの行の ＋ →「AI と壁打ちして作る」を押す", {
    sub: "同じ案内が開く。「ライセンスコードを入力」で、設定のライセンスの欄へ進む",
  })
  const view = page.locator(".taskchute-view-root")
  await recorder.click(view.locator(".drawer-toggle"))
  await recorder.click(view.locator('.navigation-nav-item[data-section="goals"]'))
  const goal = page.locator('.goal-tree__item[data-goal-path="TaskChute/Goals/講座をローンチする.md"] > .goal-tree__row')
  await expect(goal).toBeVisible()
  await recorder.hover(goal)
  await recorder.click(goal.locator(".goal-tree__add-child"))
  await recorder.click(page.locator(".menu .menu-item").filter({ hasText: "AI と壁打ちして作る" }))
  const goalDialog = page.locator(".modal.taskchute-pro-upgrade-modal")
  await expect(goalDialog).toContainText("AI とゴールを進めたり壁打ちしたりするには、TaskChute Plus Pro が必要です。")
  await recorder.pause(2000)
  // Obsidian 1.14 opens Settings in a window of its own; older ones in this window.
  const opened = page.context().waitForEvent("page", { timeout: 5000 }).catch(() => null)
  await recorder.click(goalDialog.getByRole("button", { name: "ライセンスコードを入力" }))
  const own = await opened
  const settings = own ?? page
  if (own) {
    await own.waitForLoadState()
    await recorder.follow(own)
  }
  const code = settings.locator(".taskchute-license-code-item")
  await expect(code).toBeVisible()
  await code.scrollIntoViewIfNeeded()
  await recorder.hover(code.locator("input"))
  await recorder.pause(3000)
  if (own) {
    await recorder.follow(page)
    await own.close()
  }
})
