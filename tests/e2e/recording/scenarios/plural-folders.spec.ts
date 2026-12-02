import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { openTaskChute } from "../../helpers/aiTask"
import { expect, test } from "../fixtures"

// LEV-458: TaskChute's folders are plural from now on (Tasks, Logs, Reviews),
// but a vault an older version made keeps its singular ones and nothing moves.
// Two recordings, one vault each:
//
//   plural-folders-new – a fresh vault: plural folders, and a new task lands in Tasks.
//   plural-folders-old – a vault with Task / Log / Review: they stay, no plural
//     folder appears, and a new task lands in Task next to the old one.

const TASK = "朝のメールを片づける"
const isDir = (dir: string) => fs.existsSync(dir) && fs.statSync(dir).isDirectory()

type ExplorerView = {
  revealInFolder(file: unknown): void
  fileItems: Record<string, { setCollapsed?(collapsed: boolean): void } | undefined>
}

/** Opens the file tree on the left with TaskChute and its folders unfolded. */
async function showFolders(page: Page, folders: string[]): Promise<void> {
  await page.evaluate((paths) => {
    const workspace = window.app.workspace as unknown as {
      leftSplit?: { expand?: () => void }
      getLeavesOfType(type: string): Array<{ view: unknown }>
    }
    workspace.leftSplit?.expand?.()
    const view = workspace.getLeavesOfType("file-explorer")[0]?.view as ExplorerView | undefined
    if (!view) return
    view.fileItems["TaskChute"]?.setCollapsed?.(false)
    for (const folder of paths) view.fileItems[folder]?.setCollapsed?.(false)
  }, folders)
}

const explorerItem = (page: Page, folderPath: string) =>
  page.locator(`.nav-folder-title[data-path="${folderPath}"], .nav-file-title[data-path="${folderPath}"]`)

async function addTask(page: Page, recorder: { click: (l: ReturnType<Page["locator"]>) => Promise<void> }) {
  await recorder.click(page.locator(".taskchute-view-root .add-task-button"))
  const modal = page.locator(".modal-container").filter({ has: page.locator("form") })
  await expect(modal).toBeVisible()
  await modal.locator("input").first().pressSequentially(TASK, { delay: 60 })
  await recorder.click(modal.getByRole("button", { name: "保存" }))
  await expect(modal).toHaveCount(0)
}

test("plural-folders-new", async ({ obsidian, recorder }) => {
  const { page, vaultDir } = obsidian
  await openTaskChute(page)
  for (const name of ["Tasks", "Logs", "Reviews"]) {
    await expect.poll(() => isDir(path.join(vaultDir, "TaskChute", name)), name).toBe(true)
  }
  await showFolders(page, [])
  await recorder.start("フォルダ名を複数形にそろえる：新しいボールト", {
    sub: "まだ TaskChute のフォルダがないボールトで、TaskChute を開いたところ",
  })

  await recorder.chapter("① 作られたフォルダを見る", { sub: "Tasks・Logs・Reviews と、複数形で作られる" })
  for (const name of ["Tasks", "Logs", "Reviews"]) await expect(explorerItem(page, `TaskChute/${name}`)).toBeVisible()
  for (const name of ["Task", "Log", "Review"]) expect(isDir(path.join(vaultDir, "TaskChute", name)), name).toBe(false)
  await page.mouse.move(120, 160)
  await recorder.hover(explorerItem(page, "TaskChute/Tasks"))

  await recorder.chapter("② タスクを 1 つ足す", { sub: "ノートは TaskChute/Tasks に入る" })
  await addTask(page, recorder)
  await expect.poll(() => fs.existsSync(path.join(vaultDir, "TaskChute", "Tasks", `${TASK}.md`))).toBe(true)
  await showFolders(page, ["TaskChute/Tasks"])
  await expect(explorerItem(page, `TaskChute/Tasks/${TASK}.md`)).toBeVisible()
  await recorder.hover(explorerItem(page, `TaskChute/Tasks/${TASK}.md`))
  await recorder.pause(1500)
})

test.describe("a vault an older version made", () => {
  test.use({
    seedVault: {
      "TaskChute/Task/前からあるタスク.md": "---\ntarget_date: 2026-01-01\n---\n",
      "TaskChute/Log": null,
      "TaskChute/Review": null,
    },
  })

  test("plural-folders-old", async ({ obsidian, recorder }) => {
    const { page, vaultDir } = obsidian
    await openTaskChute(page)
    await showFolders(page, ["TaskChute/Task"])
    await recorder.start("フォルダ名を複数形にそろえる：前からのボールト", {
      sub: "以前の版が作った Task・Log・Review があるボールト。フォルダは動かさない",
    })

    await recorder.chapter("① フォルダを見る", { sub: "Task・Log・Review のまま。複数形のフォルダは作られない" })
    for (const name of ["Task", "Log", "Review"]) await expect(explorerItem(page, `TaskChute/${name}`)).toBeVisible()
    for (const name of ["Tasks", "Logs", "Reviews"]) expect(isDir(path.join(vaultDir, "TaskChute", name)), name).toBe(false)
    await recorder.hover(explorerItem(page, "TaskChute/Task/前からあるタスク.md"))

    await recorder.chapter("② タスクを 1 つ足す", { sub: "ノートは前からある TaskChute/Task に入る" })
    await addTask(page, recorder)
    await expect.poll(() => fs.existsSync(path.join(vaultDir, "TaskChute", "Task", `${TASK}.md`))).toBe(true)
    expect(isDir(path.join(vaultDir, "TaskChute", "Tasks"))).toBe(false)
    await showFolders(page, ["TaskChute/Task"])
    await expect(explorerItem(page, `TaskChute/Task/${TASK}.md`)).toBeVisible()
    await recorder.hover(explorerItem(page, `TaskChute/Task/${TASK}.md`))
    await recorder.pause(1500)
  })
})
