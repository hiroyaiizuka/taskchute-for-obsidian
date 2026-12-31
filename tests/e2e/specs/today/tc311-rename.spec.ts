import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { TASK_FOLDER, openTaskChute, todayKey } from "../../helpers/aiTask"
import { readJsonFile } from "../../helpers/readJsonFile"
import { createNotes } from "../../helpers/vault"

const oldName = "資料を作る"
const newName = "発表資料を作る"
const oldPath = `${TASK_FOLDER}/${oldName}.md`
const newPath = `${TASK_FOLDER}/${newName}.md`
const taskId = "tc-original"
type Copy = { instanceId: string; originalPath: string; originalTaskId: string }

test.use({ language: "ja", isolatedHome: true })

test("a copy and its copy both open the renamed note after restart when another note takes the old name", async ({ obsidian }, info) => {
  test.setTimeout(120_000)
  const { page, vaultDir } = obsidian
  const day = await todayKey(page)
  const stateFile = path.join(vaultDir, "TaskChute", "Logs", `${day.slice(0, 7)}-state.json`)
  const note = (id: string, body: string) => `---\ntags: [task]\ntaskId: ${id}\ntarget_date: "${day}"\n---\n${body}\n`
  const replacement = note("tc-replacement", "別のタスクの本文。変更しない。")
  const oldFile = () => fs.readFileSync(path.join(vaultDir, oldPath), "utf8")
  const rows = (file: string) => obsidian.page.locator(`.taskchute-view-root .task-item[data-task-path="${file}"]`)
  const row = (id: string) => obsidian.page.locator(`.taskchute-view-root .task-item[data-instance-id="${id}"]`)
  let frame = 0
  const shot = (name: string) => {
    const prefix = String(frame++).padStart(2, "0")
    return obsidian.page.screenshot({ path: info.outputPath(`${prefix}-${name}.png`) })
  }
  const size = { width: 1320, height: 820 }

  async function savedCopies() {
    if (!fs.existsSync(stateFile)) return []
    const state = await readJsonFile<{ days: Record<string, { duplicatedInstances?: Copy[] }> }>(stateFile)
    return (state.days[day]?.duplicatedInstances ?? [])
      .map(({ instanceId, originalPath, originalTaskId }) => ({ instanceId, originalPath, originalTaskId }))
      .sort((a, b) => a.instanceId.localeCompare(b.instanceId))
  }

  async function duplicate(id: string, label: string) {
    await row(id).locator(".settings-task-button").click()
    const action = page.locator(".task-settings-tooltip .tooltip-item", { hasText: "タスクを複製" })
    await action.hover()
    await shot(label)
    await action.click()
  }

  await page.setViewportSize(size)
  await createNotes(page, { [oldPath]: note(taskId, "発表用のスライドを準備する。") })
  await openTaskChute(page)
  await expect(rows(oldPath)).toHaveCount(1)
  const original = await rows(oldPath).getAttribute("data-instance-id")
  if (!original) throw new Error("Original row has no instance ID")
  await shot("original")
  await duplicate(original, "duplicate-original")
  await expect(rows(oldPath).locator(".task-name")).toHaveText([oldName, oldName])
  await expect.poll(savedCopies).toHaveLength(1)
  const [first] = await savedCopies()
  expect(first).toMatchObject({ originalPath: oldPath, originalTaskId: taskId })
  expect(first.instanceId).not.toBe(original)
  await expect(row(first.instanceId)).toHaveAttribute("data-task-path", oldPath)
  await shot("first-copy")

  await duplicate(first.instanceId, "duplicate-copy")
  await expect(rows(oldPath).locator(".task-name")).toHaveText([oldName, oldName, oldName])
  await expect.poll(savedCopies).toHaveLength(2)
  const beforeRename = await savedCopies()
  const ids = beforeRename.map((copy) => copy.instanceId)
  expect(ids).toContain(first.instanceId)
  expect(new Set([original, ...ids]).size).toBe(3)
  for (const id of ids) await expect(row(id)).toHaveAttribute("data-task-path", oldPath)
  const copiesAt = (originalPath: string) => ids.map((instanceId) => ({ instanceId, originalPath, originalTaskId: taskId }))
  expect(beforeRename).toEqual(copiesAt(oldPath))
  await shot("before-rename")

  await page.evaluate(async ({ from, to, content }) => {
    const app = window.app as unknown as {
      vault: { getFileByPath(file: string): unknown; create(file: string, data: string): Promise<unknown> }
      fileManager: { renameFile(file: unknown, target: string): Promise<void> }
    }
    await app.fileManager.renameFile(app.vault.getFileByPath(from), to)
    await app.vault.create(from, content)
  }, { from: oldPath, to: newPath, content: replacement })

  async function checkCopies() {
    await expect(rows(newPath).locator(".task-name")).toHaveText([newName, newName, newName])
    await expect(rows(oldPath).locator(".task-name")).toHaveText([oldName])
    for (const id of ids) await expect(row(id)).toHaveAttribute("data-task-path", newPath)
    await expect.poll(savedCopies).toEqual(copiesAt(newPath))
    expect(oldFile()).toBe(replacement)
    return { copies: await savedCopies(), oldNote: oldFile() }
  }

  const beforeRestart = await checkCopies()
  await shot("after-rename")
  await obsidian.reopen()
  await obsidian.page.setViewportSize(size)
  await openTaskChute(obsidian.page)
  const afterRestart = await checkCopies()
  await shot("reopened")

  const opened = []
  for (const [index, id] of ids.entries()) {
    if (index) await openTaskChute(obsidian.page)
    const name = row(id).locator(".task-name")
    await name.hover()
    await expect.poll(() => activePath(obsidian.page)).not.toBe(newPath)
    await shot("open-copy")
    await name.click()
    await expect.poll(() => activePath(obsidian.page)).toBe(newPath)
    opened.push({ id, path: await activePath(obsidian.page) })
    await expect(obsidian.page.locator(".markdown-source-view:visible, .markdown-reading-view:visible").first()).toBeVisible()
    await shot("opened-note")
  }
  expect(oldFile()).toBe(replacement)
  fs.writeFileSync(info.outputPath("observations.json"), JSON.stringify({
    day, original, first, beforeRename, replacement, beforeRestart, afterRestart, opened, finalOldNote: oldFile(),
  }, null, 2))
})

function activePath(page: Page) {
  return page.evaluate(() => {
    const workspace = window.app.workspace as unknown as { activeLeaf: { view: { file?: { path: string } } } | null }
    return workspace.activeLeaf?.view.file?.path
  })
}
