import type { Page } from "@playwright/test"
import { PLUGIN_ID, TASK_FOLDER, openTaskChute, taskRow } from "../../helpers/aiTask"
import { expect, test } from "../fixtures"
import { createNotes } from "../helpers"

// beta.5 feedback ②③④, recorded before and after with the same file:
//
//   settings-folder(-before)  ② – turn goals on and type in the goal folder.
//       Before: no folder is filled in, and every keystroke adds a notice.
//       After: TaskChute/Goals is filled in; a half-typed folder is an error
//       under the row, and no notice appears.
//   row-badges(-before)       ③④ – press the ⚡, then pick a goal by a new name.
//       Before: the ⚡ does nothing, and the picker cannot make a goal.
//       After: the ⚡ opens the Actions dialog, the picker makes the goal and
//       links it, and the 🎯 opens the picker.
//
// Nothing is faked; the URL action is never run (the task is not started).

type Recorder = {
  click: (l: ReturnType<Page["locator"]>) => Promise<void>
  hover: (l: ReturnType<Page["locator"]>) => Promise<void>
  follow: (p: Page) => Promise<void>
  pause: (ms: number) => Promise<void>
}

const HUMAN = "マーケ定例meeting"
const humanPath = `${TASK_FOLDER}/${HUMAN}.md`
const NEW_GOAL = "講座の申し込みを 100 件にする"

function localDateKey(): string {
  const now = new Date()
  const pad = (n: number) => String(n).padStart(2, "0")
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
}

async function collapseSidebar(page: Page): Promise<void> {
  await page.evaluate(() => {
    const workspace = window.app.workspace as unknown as { leftSplit?: { collapse?: () => void } }
    workspace.leftSplit?.collapse?.()
  })
}

async function openSettings(page: Page, recorder: Recorder): Promise<Page> {
  const view = page.locator(".taskchute-view-root:visible")
  const item = view.locator('.navigation-nav-item[data-section="settings"]')
  if (!(await item.isVisible())) await recorder.click(view.locator(".drawer-toggle"))
  const opened = page.context().waitForEvent("page")
  await recorder.click(item)
  const settings = await opened
  await settings.waitForLoadState()
  await recorder.follow(settings)
  return settings
}

/** Notices in either window: Obsidian shows them in the window that is in front. */
const noticeCount = async (page: Page, settings: Page) =>
  (await page.locator(".notice").count()) + (await settings.locator(".notice").count())

const goalFolderSetting = (page: Page) =>
  page.evaluate((id) => (window.app.plugins.plugins[id] as { settings: Record<string, unknown> }).settings.goalsFolder, PLUGIN_ID)

async function typeGoalFolder(page: Page, settings: Page, recorder: Recorder): Promise<void> {
  const enable = settings.locator(".setting-item", { hasText: "ゴール機能を有効化" })
  await enable.scrollIntoViewIfNeeded()
  await recorder.click(enable.locator(".checkbox-container"))
  const folderRow = settings.locator(".setting-item", { hasText: "ゴールのフォルダ" })
  await expect(folderRow).toBeVisible()
  const input = folderRow.locator("input")
  await recorder.click(input)
  // Typed over what is there, a key at a time, the way a person would.
  await input.selectText()
  await input.pressSequentially("Goals/講座", { delay: 220 })
}

const SETTINGS_OPENING = {
  title: "設定でゴール機能をオンにして、ゴールのフォルダを打つ",
  sub: "まだゴールのフォルダは決めていない。「Goals/講座」というフォルダはない",
}

test("settings-folder-before", async ({ obsidian, recorder }) => {
  const { page } = obsidian
  await collapseSidebar(page)
  await openTaskChute(page)
  await recorder.start(`直す前：${SETTINGS_OPENING.title}`, { sub: SETTINGS_OPENING.sub })
  await recorder.chapter("① 設定を開き、ゴール機能をオンにしてフォルダを打つ", {
    sub: "フォルダは空のまま。1 文字打つたびに「フォルダが見つかりません」の通知が積み上がる",
  })
  const settings = await openSettings(page, recorder)
  await typeGoalFolder(page, settings, recorder)
  await expect.poll(() => noticeCount(page, settings)).toBeGreaterThan(3)
  await recorder.pause(3000)
  await recorder.follow(page)
  await settings.close()
})

test("settings-folder", async ({ obsidian, recorder }) => {
  const { page } = obsidian
  await collapseSidebar(page)
  await openTaskChute(page)
  await recorder.start(`直した後：${SETTINGS_OPENING.title}`, { sub: SETTINGS_OPENING.sub })
  await recorder.chapter("① 設定を開き、ゴール機能をオンにしてフォルダを打つ", {
    sub: "オンにすると TaskChute/Goals が入る。ないフォルダは欄の下のエラーで、通知は出ず、保存もされない",
  })
  const settings = await openSettings(page, recorder)
  await typeGoalFolder(page, settings, recorder)
  const folderRow = settings.locator(".setting-item", { hasText: "ゴールのフォルダ" })
  await expect(folderRow).toContainText("フォルダが見つかりません: Goals/講座")
  expect(await noticeCount(page, settings)).toBe(0)
  expect(await goalFolderSetting(page)).toBe("TaskChute/Goals")
  await recorder.pause(3000)
  await recorder.follow(page)
  await settings.close()
})

async function setUpRow(page: Page): Promise<void> {
  await page.evaluate(
    ([id]) => {
      const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown> }
      plugin.settings.goalFeatureEnabled = true
      plugin.settings.goalsFolder = "Goals"
    },
    [PLUGIN_ID] as const,
  )
  await page.evaluate(async () => {
    const vault = window.app.vault as unknown as { createFolder(p: string): Promise<unknown> }
    await vault.createFolder("Goals").catch(() => undefined)
  })
  await createNotes(page, {
    [humanPath]: [
      "---",
      "tags:",
      "  - task",
      `target_date: "${localDateKey()}"`,
      "task_actions:",
      "  - type: open_url",
      "    url: https://zoom.us/j/123456789",
      "    open_in: browser",
      "---",
      "",
    ].join("\n"),
  })
  await collapseSidebar(page)
  await openTaskChute(page)
}

const ROW_OPENING = {
  title: "タスクの行の ⚡ を押し、ゴールのない状態からゴールをつなぐ",
  sub: "「マーケ定例meeting」に、Zoom を開くアクションが付いている。ゴールはまだ 1 つもない",
}

async function openGoalPicker(page: Page, recorder: Recorder) {
  const row = taskRow(page, humanPath)
  await recorder.click(row.locator(".settings-task-button"))
  await recorder.click(page.locator(".task-settings-tooltip .task-goal-menu-item"))
  const picker = page.locator(".taskchute-goal-picker")
  await expect(picker).toBeVisible()
  await picker.locator(".prompt-input").pressSequentially(NEW_GOAL, { delay: 90 })
  return picker
}

test("row-badges-before", async ({ obsidian, recorder }) => {
  const { page } = obsidian
  await setUpRow(page)
  const row = taskRow(page, humanPath)
  await recorder.start(`直す前：${ROW_OPENING.title}`, { sub: ROW_OPENING.sub })

  await recorder.chapter("① 行の ⚡ を押す", { sub: "説明が出るだけで、何も開かない" })
  await recorder.click(row.locator(".task-actions-badge"))
  await recorder.pause(2500)
  expect(await page.locator(".modal.task-actions-modal").count()).toBe(0)

  await recorder.chapter("② ⚙ →「ゴール」で、新しいゴールの名前を打つ", {
    sub: "「ゴールはまだありません」と出るだけで、ここでは作れない",
  })
  const picker = await openGoalPicker(page, recorder)
  await recorder.pause(2500)
  expect(await picker.locator(".taskchute-goal-picker__create").count()).toBe(0)
  await page.keyboard.press("Escape")
})

test("row-badges", async ({ obsidian, recorder }) => {
  const { page } = obsidian
  await setUpRow(page)
  const row = taskRow(page, humanPath)
  await recorder.start(`直した後：${ROW_OPENING.title}`, { sub: ROW_OPENING.sub })

  await recorder.chapter("① 行の ⚡ を押す", { sub: "⚙ メニューと同じ「アクション」の画面が開く。タスクは開始しない" })
  await recorder.click(row.locator(".task-actions-badge"))
  const modal = page.locator(".modal.task-actions-modal")
  await expect(modal).toBeVisible()
  await expect(modal.locator(".task-actions-url")).toHaveValue("https://zoom.us/j/123456789")
  await recorder.pause(2500)
  await recorder.click(modal.getByRole("button", { name: "キャンセル" }))
  await expect(modal).toHaveCount(0)

  await recorder.chapter("② ⚙ →「ゴール」で、新しいゴールの名前を打って選ぶ", {
    sub: "「＋「…」というゴールを作ってつなぐ」が出る。選ぶとゴールができ、行に 🎯 が付く",
  })
  const picker = await openGoalPicker(page, recorder)
  const create = picker.locator(".taskchute-goal-picker__create")
  await expect(create).toBeVisible()
  await recorder.click(create)
  await expect(row.locator(".task-goal-badge")).toBeVisible()
  await recorder.pause(1500)

  await recorder.chapter("③ 行の 🎯 を押す", { sub: "⚙ メニューと同じ、ゴールを選ぶ画面が開く" })
  await recorder.click(row.locator(".task-goal-badge"))
  await expect(page.locator(".taskchute-goal-picker")).toBeVisible()
  await recorder.pause(2500)
  await page.keyboard.press("Escape")
})
