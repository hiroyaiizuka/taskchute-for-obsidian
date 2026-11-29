import type { Page } from "@playwright/test"
import { PLUGIN_ID, openTaskChute } from "../../helpers/aiTask"
import { expect, test } from "../fixtures"
import type { Recorder } from "../recorder"

// LEV-420: goals are one note per goal, nested by `parent_goal`. Follows the
// issue's acceptance list: off by default, the setting and its folder, the
// "Create goal" command, the template, the parent link, and the parent
// picker that never offers the goal itself or one below it.

const GOALS = "Goals"

function setting(page: Page, key: string): Promise<unknown> {
  return page.evaluate(
    ([id, k]) => (window.app.plugins.plugins[id] as { settings: Record<string, unknown> }).settings[k],
    [PLUGIN_ID, key] as const,
  )
}

async function frontmatterOf(page: Page, file: string): Promise<Record<string, unknown> | undefined> {
  return page.evaluate((p) => {
    const app = window.app as unknown as {
      metadataCache: { getCache(path: string): { frontmatter?: Record<string, unknown> } | null }
    }
    return app.metadataCache.getCache(p)?.frontmatter
  }, file)
}

/** Runs a command from the command palette, as a person would. */
async function runFromPalette(page: Page, recorder: Recorder, name: string): Promise<void> {
  await page.evaluate(() => window.app.commands.executeCommandById("command-palette:open"))
  const input = page.locator(".prompt-input")
  await input.waitFor()
  await input.pressSequentially(name, { delay: 60 })
  const item = page.locator(".suggestion-item", { hasText: name }).first()
  await item.waitFor()
  await recorder.pause(600)
  await recorder.click(item)
}

async function fillGoal(page: Page, recorder: Recorder, name: string, parent?: string, due?: string): Promise<void> {
  const modal = page.locator(".modal.goal-form-modal")
  await expect(modal).toBeVisible()
  const nameInput = modal.locator(".goal-form-name")
  await expect(nameInput).toBeFocused()
  await nameInput.pressSequentially(name, { delay: 50 })
  if (parent) {
    const select = modal.locator(".goal-form-parent")
    await recorder.hover(select)
    await select.selectOption({ label: parent })
  }
  if (due) {
    const dueInput = modal.locator(".goal-form-due")
    await recorder.hover(dueInput)
    await dueInput.fill(due)
  }
  await recorder.pause(600)
  await recorder.click(modal.getByRole("button", { name: "作る" }))
  await expect(modal).toHaveCount(0)
  await expect.poll(() => frontmatterOf(page, `${GOALS}/${name}.md`)).toBeTruthy()
}

test("goal-notes", async ({ obsidian, recorder }) => {
  const { page } = obsidian
  await page.evaluate(async (folder) => {
    await (window.app.vault as unknown as { createFolder(path: string): Promise<unknown> }).createFolder(folder)
  }, GOALS)
  await page.evaluate(() => {
    const workspace = window.app.workspace as unknown as { leftSplit?: { collapse?: () => void } }
    workspace.leftSplit?.collapse?.()
  })
  await openTaskChute(page)
  expect(await setting(page, "goalFeatureEnabled")).toBe(false)

  await recorder.start("ゴールを、1 ゴール 1 ノートで作る", {
    sub: "ゴール機能は、はじめはオフ。設定でオンにする",
    say: "ゴールを、1 ゴール 1 ノートで作ります。ゴール機能は、はじめはオフです。",
  })

  await recorder.chapter("① 設定で「ゴール機能を有効化」をオンにする", {
    sub: "「ゴールのフォルダ」の欄が出る。Goals を選ぶ",
  })
  const view = page.locator(".taskchute-view-root:visible")
  const navItem = view.locator('.navigation-nav-item[data-section="settings"]')
  if (!(await navItem.isVisible())) await recorder.click(view.locator(".drawer-toggle"))
  const opened = page.context().waitForEvent("page")
  await recorder.click(navItem)
  const settings = await opened
  await settings.waitForLoadState()
  await recorder.follow(settings)
  const toggleRow = settings.locator(".setting-item", { hasText: "ゴール機能を有効化" })
  await toggleRow.scrollIntoViewIfNeeded()
  const folderRow = settings.locator(".setting-item", { hasText: "ゴールのフォルダ" })
  await expect(folderRow).toBeHidden()
  await recorder.click(toggleRow.locator(".checkbox-container"))
  await expect.poll(() => setting(page, "goalFeatureEnabled")).toBe(true)
  await expect(folderRow).toBeVisible()
  const folderInput = folderRow.locator("input")
  await recorder.click(folderInput)
  // Filled in one go: the folder field checks every keystroke and would
  // pile up "folder not found" notices for G, Go, Goa…
  await folderInput.fill(GOALS)
  await folderInput.press("Enter")
  await folderInput.blur()
  await expect.poll(() => setting(page, "goalsFolder")).toBe(GOALS)
  await recorder.pause(1200)
  await recorder.follow(page)
  await settings.close()

  await recorder.chapter("② コマンド「ゴールを作る」で、いちばん上のゴールを作る", {
    sub: "名前と期限を入れる。ひな形つきのノートができる",
  })
  await runFromPalette(page, recorder, "ゴールを作る")
  await fillGoal(page, recorder, "講座をローンチする", undefined, "2026-12-23")
  expect(await frontmatterOf(page, `${GOALS}/講座をローンチする.md`)).toMatchObject({ status: "todo", due: "2026-12-23" })
  await expect(page.locator(".workspace-leaf.mod-active .markdown-source-view, .workspace-leaf.mod-active .markdown-reading-view").first()).toContainText("達成ライン")
  await recorder.pause(2500)

  await recorder.chapter("③ 子のゴールを作り、親ゴールを選ぶ", {
    sub: "parent_goal に親へのリンクが入り、親子になる",
  })
  await runFromPalette(page, recorder, "ゴールを作る")
  await fillGoal(page, recorder, "教材を作る", "講座をローンチする")
  expect(await frontmatterOf(page, `${GOALS}/教材を作る.md`)).toMatchObject({ parent_goal: "[[講座をローンチする]]" })
  await recorder.pause(2500)

  await recorder.chapter("④ 親ゴールを変える画面では、自分と子孫は選べない", {
    sub: "「講座をローンチする」の親の候補に、子の「教材を作る」は出ない",
  })
  await page.evaluate(async (p) => {
    const app = window.app as unknown as {
      vault: { getAbstractFileByPath(path: string): unknown }
      workspace: { getLeaf(newLeaf: boolean): { openFile(file: unknown): Promise<void> } }
    }
    await app.workspace.getLeaf(false).openFile(app.vault.getAbstractFileByPath(p))
  }, `${GOALS}/講座をローンチする.md`)
  await runFromPalette(page, recorder, "親ゴールを変える")
  const modal = page.locator(".modal.goal-form-modal")
  await expect(modal).toBeVisible()
  const options = await modal.locator(".goal-form-parent option").allTextContents()
  expect(options).toEqual(["なし（いちばん上のゴール）"])
  await recorder.hover(modal.locator(".goal-form-parent"))
  await recorder.pause(2500)
  await recorder.click(modal.getByRole("button", { name: "キャンセル" }))
})
