import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, TASK_FOLDER, openTaskChute, rowState, taskRow, todayKey } from "../../helpers/aiTask"

// LEV-462: running comments on a project-linked task sync immediately to the
// project note's log section (add/edit/delete without duplicates), and the
// post-execution comment lands at the end of the same task block with `✓ `.
test.use({ isolatedHome: true, language: "ja" })

const PROJECTS = "Projects"
const confirmDialog = (page: Page) => page.locator(".modal-container .taskchute-confirm-modal")

async function createNote(page: Page, file: string, lines: string[]): Promise<void> {
  await page.evaluate(
    async ([target, data]) => {
      const vault = window.app.vault as unknown as {
        getAbstractFileByPath(path: string): unknown
        createFolder(path: string): Promise<unknown>
        create(path: string, data: string): Promise<unknown>
      }
      const folder = target.slice(0, target.lastIndexOf("/"))
      if (folder && !vault.getAbstractFileByPath(folder)) {
        await vault.createFolder(folder).catch(() => undefined)
      }
      await vault.create(target, data)
    },
    [file, lines.join("\n")] as const,
  )
  await page.waitForFunction((p) => {
    const app = window.app as unknown as { metadataCache: { getCache(path: string): { frontmatter?: unknown } | null } }
    return !!app.metadataCache.getCache(p)?.frontmatter
  }, file)
}

async function setProjectsFolder(page: Page, folder: string): Promise<void> {
  await page.evaluate(
    ([id, value]) => {
      const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown> }
      plugin.settings.projectsFolder = value
    },
    [PLUGIN_ID, folder] as const,
  )
}

async function startTask(page: Page, taskPath: string): Promise<void> {
  const row = taskRow(page, taskPath)
  await row.locator(".play-stop-button").click()
  await expect.poll(() => rowState(row)).toBe("running")
}

async function stopTask(page: Page, taskPath: string): Promise<void> {
  const row = taskRow(page, taskPath)
  await row.locator(".play-stop-button").click()
  await expect.poll(() => rowState(row)).toBe("done")
}

const readVaultFile = (vaultDir: string, relativePath: string): string =>
  fs.readFileSync(path.join(vaultDir, relativePath), "utf8")

test("syncs running comment add, edit, delete and post-execution comment to the linked project note", async ({
  obsidian,
}) => {
  const { page, vaultDir } = obsidian
  const today = await todayKey(page)
  const projectPath = `${PROJECTS}/Project - 登壇発表.md`
  const taskPath = `${TASK_FOLDER}/登壇発表.md`

  await setProjectsFolder(page, PROJECTS)
  await createNote(page, projectPath, [
    "---",
    "status: in-progress",
    "---",
    "# 登壇発表",
    "",
    "準備メモ。",
    "",
  ])
  await createNote(page, taskPath, [
    "---",
    "tags:",
    "  - task",
    `target_date: "${today}"`,
    'project: "[[Project - 登壇発表]]"',
    "---",
    "",
  ])

  await openTaskChute(page)
  await startTask(page, taskPath)

  const row = taskRow(page, taskPath)
  await row.locator(".comment-button").click()
  const popover = page.locator(".taskchute-task-comments-popover")
  const composer = popover.locator(".taskchute-day-comments-window__input textarea")
  await expect(composer).toBeFocused()

  // 1. Add first running comment -> immediately written to the project note with HH:MM
  await composer.fill("今登壇中です。すごい緊張しています")
  await composer.press("Enter")
  await expect(popover.locator(".taskchute-comment-text")).toHaveText(["今登壇中です。すごい緊張しています"])
  const firstTime = (await popover.locator(".taskchute-comment-list time").first().textContent())?.trim() ?? ""
  expect(firstTime).toMatch(/^\d{2}:\d{2}$/)

  await expect
    .poll(() => readVaultFile(vaultDir, projectPath))
    .toContain(
      [
        "## ログ",
        `- [[${today}]]`,
        "    - 登壇発表",
        `        - ${firstTime} 今登壇中です。すごい緊張しています`,
      ].join("\n"),
    )

  // 2. Add second running comment -> appended in order
  await composer.fill("消す予定のメモ")
  await composer.press("Enter")
  await expect(popover.locator(".taskchute-comment-text")).toHaveText([
    "今登壇中です。すごい緊張しています",
    "消す予定のメモ",
  ])
  const secondTime = (await popover.locator(".taskchute-comment-list time").nth(1).textContent())?.trim() ?? ""
  await expect
    .poll(() => readVaultFile(vaultDir, projectPath))
    .toContain(
      [
        `        - ${firstTime} 今登壇中です。すごい緊張しています`,
        `        - ${secondTime} 消す予定のメモ`,
      ].join("\n"),
    )

  // 3. Edit first running comment in place -> updated in place without duplicates
  const firstItem = popover.locator(".taskchute-comment-list > li").first()
  await firstItem.hover()
  await firstItem.locator(".taskchute-comment-edit").click()
  const editor = popover.locator("li.is-editing textarea")
  await expect(editor).toBeFocused()
  await editor.fill("今登壇中です。落ち着いてきた")
  await editor.press("Enter")
  await expect(popover.locator(".taskchute-comment-text")).toHaveText([
    "今登壇中です。落ち着いてきた",
    "消す予定のメモ",
  ])
  await expect.poll(() => readVaultFile(vaultDir, projectPath)).toContain(`        - ${firstTime} 今登壇中です。落ち着いてきた`)
  expect(readVaultFile(vaultDir, projectPath)).not.toContain("すごい緊張しています")

  // 4. Delete second running comment -> removed from the project note
  const secondItem = popover.locator(".taskchute-comment-list > li").nth(1)
  await secondItem.hover()
  await secondItem.locator(".taskchute-comment-delete").click()
  await expect(confirmDialog(page)).toContainText("消す予定のメモ")
  await confirmDialog(page).locator(".mod-warning").click()
  await expect(popover.locator(".taskchute-comment-text")).toHaveText(["今登壇中です。落ち着いてきた"])
  await expect.poll(() => readVaultFile(vaultDir, projectPath)).not.toContain("消す予定のメモ")

  // 5. Add another running comment -> appended chronologically
  await composer.fill("質疑応答に入った")
  await composer.press("Enter")
  await expect(popover.locator(".taskchute-comment-text")).toHaveText([
    "今登壇中です。落ち着いてきた",
    "質疑応答に入った",
  ])
  const thirdTime = (await popover.locator(".taskchute-comment-list time").nth(1).textContent())?.trim() ?? ""
  await expect
    .poll(() => readVaultFile(vaultDir, projectPath))
    .toContain(
      [
        `        - ${firstTime} 今登壇中です。落ち着いてきた`,
        `        - ${thirdTime} 質疑応答に入った`,
      ].join("\n"),
    )

  // Close popover, complete task, and write post-execution comment
  await page.keyboard.press("Escape")
  await expect(popover).toHaveCount(0)
  await stopTask(page, taskPath)

  await row.locator(".comment-button").click()
  const modal = page.locator(".taskchute-comment-modal")
  await expect(modal).toBeVisible()
  await modal.locator(".taskchute-comment-setting textarea").fill("無事やり切れた！質疑応答の時間がちょうど良かった")
  await modal.locator(".modal-button-container button.create").click()
  await expect(modal).toHaveCount(0)

  const expectedFinal = [
    "---",
    "status: in-progress",
    "---",
    "# 登壇発表",
    "",
    "準備メモ。",
    "",
    "## ログ",
    `- [[${today}]]`,
    "    - 登壇発表",
    `        - ${firstTime} 今登壇中です。落ち着いてきた`,
    `        - ${thirdTime} 質疑応答に入った`,
    "        - ✓ 無事やり切れた！質疑応答の時間がちょうど良かった",
    "",
  ].join("\n")

  await expect.poll(() => readVaultFile(vaultDir, projectPath)).toBe(expectedFinal)

  // Open the project note in a split pane to verify it displays cleanly alongside TaskChute
  await page.evaluate(async (target) => {
    const vault = window.app.vault as unknown as { getAbstractFileByPath(p: string): unknown }
    const file = vault.getAbstractFileByPath(target)
    const workspace = window.app.workspace as unknown as {
      getLeaf(mode: string): { openFile(f: unknown): Promise<void> }
    }
    await workspace.getLeaf("split").openFile(file)
  }, projectPath)
  await expect(
    page.locator(".workspace-leaf .view-header-title", { hasText: "Project - 登壇発表" }),
  ).toBeVisible()
})

test("does not touch project notes for unlinked tasks and removes empty headings when the last running comment is deleted", async ({
  obsidian,
}) => {
  const { page, vaultDir } = obsidian
  const today = await todayKey(page)
  const projectPath = `${PROJECTS}/Project - 検証プロジェクト.md`
  const linkedTaskPath = `${TASK_FOLDER}/メモ確認.md`
  const unlinkedTaskPath = `${TASK_FOLDER}/単独タスク.md`
  const initialProjectNote = ["---", "status: in-progress", "---", "# 検証プロジェクト", ""].join("\n")

  await setProjectsFolder(page, PROJECTS)
  await createNote(page, projectPath, initialProjectNote.split("\n"))
  await createNote(page, linkedTaskPath, [
    "---",
    "tags:",
    "  - task",
    `target_date: "${today}"`,
    'project: "[[Project - 検証プロジェクト]]"',
    "---",
    "",
  ])
  await createNote(page, unlinkedTaskPath, [
    "---",
    "tags:",
    "  - task",
    `target_date: "${today}"`,
    "---",
    "",
  ])

  await openTaskChute(page)

  // Unlinked task: adding a running comment leaves the project note untouched
  await startTask(page, unlinkedTaskPath)
  await taskRow(page, unlinkedTaskPath).locator(".comment-button").click()
  const popover = page.locator(".taskchute-task-comments-popover")
  const composer = popover.locator(".taskchute-day-comments-window__input textarea")
  await composer.fill("プロジェクトなしメモ")
  await composer.press("Enter")
  await expect(popover.locator(".taskchute-comment-text")).toHaveText(["プロジェクトなしメモ"])
  await page.keyboard.press("Escape")
  await expect(popover).toHaveCount(0)
  expect(readVaultFile(vaultDir, projectPath)).toBe(initialProjectNote)

  // Linked task: add one running comment, then delete it -> empty task & date entries are removed
  await startTask(page, linkedTaskPath)
  await taskRow(page, linkedTaskPath).locator(".comment-button").click()
  await composer.fill("一時メモ")
  await composer.press("Enter")
  await expect(popover.locator(".taskchute-comment-text")).toHaveText(["一時メモ"])
  await expect.poll(() => readVaultFile(vaultDir, projectPath)).toContain("    - メモ確認")

  const onlyItem = popover.locator(".taskchute-comment-list > li").first()
  await onlyItem.hover()
  await onlyItem.locator(".taskchute-comment-delete").click()
  await confirmDialog(page).locator(".mod-warning").click()
  await expect(popover.locator(".taskchute-comment-text")).toHaveCount(0)

  await expect.poll(() => readVaultFile(vaultDir, projectPath)).toBe(
    ["---", "status: in-progress", "---", "# 検証プロジェクト", "", "## ログ", ""].join("\n"),
  )
})
