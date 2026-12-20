import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, createLinkedPair, enableAiTasks, showBoard, taskRow } from "../../helpers/aiTask"

const items = "TaskChute/AI/Items"
const one = items + "/q-7a.md"
const two = items + "/q-7b.md"
const card = items + "/c-first.md"
const today = ".taskchute-view-root"
const tree = ".goal-tree-view__header"

function note(id: string, status = "needs_you") {
  const isCard = id === "c-first"
  const source = isCard ? "bot: manager" : "taskId: tc-task-abc12345\nrunId: ai-run-" + (id === "q-7a" ? "42" : "43")
  const fields = [
    "---", "schemaVersion: 1", "itemId: " + id, "kind: " + (isCard ? "card" : "question"),
    "status: " + status, 'createdAt: "2026-12-21T00:00:00Z"', "dedupeKey: opaque-" + id,
    "question: 動画の一覧はどの形式で作りますか？", 'options: ["CSV（タイトル,再生数）", "Markdown の表"]', source,
  ]
  if (id === "q-7a") fields.push("project: TaskChute/Projects/YouTube の企画.md", "recommend: Markdown の表")
  if (status === "done" || status === "in_progress") {
    fields.push("answer: Markdown の表", 'answeredAt: "2026-12-21T00:01:00Z"', "answeredVia: ui")
  }
  return [...fields, "---", "Keep this body.", ""].join("\n")
}

// Only the fixture acts as the writer. Check actual bytes in its throwaway vault.
async function change(page: Page, target: string, data: string, action: "put" | "rename" | "delete" = "put") {
  await page.evaluate(async ([file, value, op]) => {
    const vault = window.app.vault as unknown as {
      getAbstractFileByPath(path: string): unknown
      create(path: string, data: string): Promise<unknown>
      modify(file: unknown, data: string): Promise<void>
      rename(file: unknown, to: string): Promise<void>
      delete(file: unknown): Promise<void>
    }
    const current = vault.getAbstractFileByPath(file)
    if (op === "rename") await vault.rename(current, value)
    else if (op === "delete") await vault.delete(current)
    else if (current) await vault.modify(current, value)
    else await vault.create(file, value)
  }, [target, data, action] as const)
}

test.describe("Navigate between today, the command center and the tree", () => {
  test("a missing mailbox stays absent and Pro controls follow license changes", async ({ obsidian }) => {
    const { page, vaultDir } = obsidian
    const pair = await createLinkedPair(page)
    await page.evaluate(id => window.app.commands.executeCommandById(id), PLUGIN_ID + ":open-taskchute-view")
    await expect(taskRow(page, pair.aiPath)).toBeVisible()
    await expect(taskRow(page, pair.humanPath)).toBeVisible()
    await expect(page.locator(".ai-board-view-switch")).toHaveCount(0)
    await page.locator(".tc-center-button").press("Enter")
    await expect(page.locator(".tc-center-message")).toContainText("Pro")
    await expect(page.locator(".tc-center-run")).toHaveCount(0)
    await enableAiTasks(page, "")
    await expect(page.locator(".tc-center-message")).toHaveText("No active AI tasks")
    await page.locator(".tc-center .tc-screen-down").click()
    await expect(taskRow(page, pair.aiPath)).toHaveCount(0)
    await showBoard(page, "ai")
    await expect(taskRow(page, pair.aiPath)).toBeVisible()
    await expect(taskRow(page, pair.humanPath)).toHaveCount(0)
    await page.evaluate(id => {
      const { licenseManager } = window.app.plugins.plugins[id] as {
        licenseManager: { isActive(): boolean; listeners: Set<() => void> }
      }
      licenseManager.isActive = () => false
      for (const listener of licenseManager.listeners) listener()
    }, PLUGIN_ID)
    await expect(page.locator(".ai-board-view-switch")).toHaveCount(0)
    await expect(taskRow(page, pair.humanPath)).toBeVisible()
    await expect(taskRow(page, pair.aiPath)).toBeVisible()
    await page.locator(".tc-center-button").click()
    await expect(page.locator(".tc-center-message")).toContainText("Pro")
    expect(fs.existsSync(path.join(vaultDir, items))).toBe(false)
  })

  test.describe("Shared waiting count", () => {
    test.use({ seedVault: { [items]: null, "Goals/Launch.md": "---\nstatus: todo\n---\n" } })
    test("both buttons track questions and cards without changing their files", async ({ obsidian }) => {
      const { page, vaultDir } = obsidian
      await page.evaluate(id => {
        const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown> }
        Object.assign(plugin.settings, { goalFeatureEnabled: true, goalsFolder: "Goals" })
        window.app.commands.executeCommandById(id + ":open-taskchute-view")
      }, PLUGIN_ID)
      const badge = (root: string) => page.locator(root + " .tc-waiting")
      const read = (file: string) => fs.readFileSync(path.join(vaultDir, file), "utf8")
      await expect(badge(today)).toHaveText("0")
      await change(page, one, note("q-7a"))
      await expect(badge(today)).toHaveText("1")
      await change(page, one, note("q-7a"))
      await expect(badge(today)).toHaveText("1")
      await page.locator(today + " .tc-center-button").click()
      await page.locator(".tc-center .tc-screen-up").click()
      await expect(badge(tree)).toHaveText("1")
      await change(page, two, note("q-7b"))
      await expect(badge(tree)).toHaveText("2")
      await expect(badge(today)).toHaveText("2")
      expect(read(one)).toBe(note("q-7a"))
      expect(read(two)).toBe(note("q-7b"))
      await change(page, one, note("q-7a", "done"))
      await expect(badge(tree)).toHaveText("1")
      await change(page, two, note("q-7b", "canceled"))
      await expect(badge(tree)).toHaveText("0")
      await change(page, card, note("c-first"))
      await expect(badge(tree)).toHaveText("1")
      await change(page, card, note("c-first", "in_progress"))
      await expect(badge(tree)).toHaveText("0")
      await change(page, two, note("q-7b"))
      await expect(badge(tree)).toHaveText("1")
      await change(page, two, "q-7b.md", "rename")
      await expect(badge(tree)).toHaveText("0")
      await change(page, "q-7b.md", two, "rename")
      await expect(badge(tree)).toHaveText("1")
      await change(page, two, "", "delete")
      await expect(badge(tree)).toHaveText("0")
      await page.locator(tree + " .tc-center-button").click()
      await page.locator(".tc-center .tc-screen-down").click()
      await expect(badge(today)).toBeHidden()
      await expect(badge(today)).toHaveText("0")
      expect(read(one)).toBe(note("q-7a", "done"))
      expect(read(card)).toBe(note("c-first", "in_progress"))
      expect(fs.readdirSync(path.join(vaultDir, items)).sort()).toEqual(["c-first.md", "q-7a.md"])
    })
  })
})
