import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID } from "../../helpers/aiTask"
import { readJsonFile } from "../../helpers/readJsonFile"

// LEV-458: a new vault gets plural folders (Tasks, Logs, Reviews); a vault an
// older version made keeps its singular ones, and nothing is moved.

type PluginWindow = {
  vault: {
    getAbstractFileByPath(p: string): unknown
  }
  plugins: {
    plugins: Record<
      string,
      {
        pathManager?: {
          getTaskFolderPath(): string
          getLogDataPath(): string
          getReviewDataPath(): string
          getProjectFolderPath(): string | null
          hasConflictingFolders?(kind: "task" | "log" | "review" | "project" | "goal"): boolean
          peekGroupFolderPath?(kind: "task" | "log" | "review" | "project" | "goal"): string | null
          flushRememberedFolderNames?(): Promise<void>
        }
      }
    >
  }
}

async function folders(page: Page): Promise<{ task: string; log: string; review: string; project: string | null }> {
  await page.waitForFunction((id) => !!(window.app as unknown as PluginWindow).plugins.plugins[id]?.pathManager, PLUGIN_ID)
  await page.waitForFunction(() => window.app.workspace.layoutReady)
  // #554 throws AmbiguousFolderError until startup folder verification settles; wait for it before querying.
  await page.waitForFunction((id) => {
    const app = window.app as unknown as PluginWindow
    const pm = app.plugins.plugins[id]?.pathManager
    if (!pm) return false
    if (!pm.peekGroupFolderPath) return true
    for (const kind of ["task", "log", "review"] as const) {
      const settled = pm.peekGroupFolderPath(kind)
      if (!settled || !app.vault.getAbstractFileByPath(settled)) return false
    }
    return pm.peekGroupFolderPath("project") !== null
  }, PLUGIN_ID)
  return page.evaluate((id) => {
    const pm = (window.app as unknown as PluginWindow).plugins.plugins[id].pathManager!
    return {
      task: pm.getTaskFolderPath(),
      log: pm.getLogDataPath(),
      review: pm.getReviewDataPath(),
      project: pm.getProjectFolderPath(),
    }
  }, PLUGIN_ID)
}

const isDir = (dir: string) => fs.existsSync(dir) && fs.statSync(dir).isDirectory()

/** The folder names the plugin has written to its settings. */
async function rememberedNames(vaultDir: string): Promise<Record<string, string> | undefined> {
  const file = path.join(vaultDir, ".obsidian", "plugins", PLUGIN_ID, "data.json")
  if (!fs.existsSync(file)) return undefined
  return (await readJsonFile<{ folderNames?: Record<string, string> }>(file)).folderNames
}

test.describe("a new vault", () => {
  test("gets plural folders, and no project folder until a project is made", async ({ obsidian }) => {
    const { page, vaultDir } = obsidian
    expect(await folders(page)).toEqual({
      task: "TaskChute/Tasks",
      log: "TaskChute/Logs",
      review: "TaskChute/Reviews",
      project: "TaskChute/Projects",
    })
    for (const name of ["Tasks", "Logs", "Reviews"]) {
      await expect.poll(() => isDir(path.join(vaultDir, "TaskChute", name)), name).toBe(true)
    }
    for (const name of ["Task", "Log", "Review", "Projects", "Project"]) {
      expect(isDir(path.join(vaultDir, "TaskChute", name)), name).toBe(false)
    }
  })
})

test.describe("a vault an older version made", () => {
  test.use({
    seedVault: {
      "TaskChute/Task/Old task.md": "---\ntarget_date: 2026-01-01\n---\n",
      "TaskChute/Log": null,
      "TaskChute/Review": null,
      "TaskChute/Project": null,
    },
  })

  test("keeps its singular folders and makes no plural ones", async ({ obsidian }) => {
    const { page, vaultDir } = obsidian
    expect(await folders(page)).toEqual({
      task: "TaskChute/Task",
      log: "TaskChute/Log",
      review: "TaskChute/Review",
      project: "TaskChute/Project",
    })
    // Remembered only after the vault was listed, i.e. after the startup folders were made.
    await expect.poll(() => rememberedNames(vaultDir)).toEqual({ task: "Task", log: "Log", review: "Review", project: "Project" })
    for (const name of ["Tasks", "Logs", "Reviews", "Projects"]) {
      expect(isDir(path.join(vaultDir, "TaskChute", name)), name).toBe(false)
    }
    expect(fs.existsSync(path.join(vaultDir, "TaskChute", "Task", "Old task.md"))).toBe(true)
  })
})

// Both spellings in one vault: a hand-made folder, or a device that synced late.

const TASK_NOTE = "---\ntarget_date: 2026-01-01\n---\n"
const settingsFile = `.obsidian/plugins/${PLUGIN_ID}/data.json`

test.describe("a vault with both spellings, both holding notes", () => {
  test.use({
    seedVault: {
      "TaskChute/Task/Old task.md": TASK_NOTE,
      "TaskChute/Tasks/New task.md": TASK_NOTE,
    },
  })

  test("waits for a choice, keeps both notes and saves no guess", async ({ obsidian }) => {
    const { page, vaultDir } = obsidian
    await page.waitForFunction((id) => !!(window.app as unknown as PluginWindow).plugins.plugins[id]?.pathManager, PLUGIN_ID)
    await page.waitForFunction(() => window.app.workspace.layoutReady)
    for (const name of ["Logs", "Reviews"]) {
      await expect.poll(() => isDir(path.join(vaultDir, "TaskChute", name)), name).toBe(true)
    }
    const state = await page.evaluate(async (id) => {
      const pm = (window.app as unknown as PluginWindow).plugins.plugins[id].pathManager!
      const peeked = pm.peekGroupFolderPath ? pm.peekGroupFolderPath("task") : "unsupported"
      let threw = false
      try {
        pm.getTaskFolderPath()
      } catch {
        threw = true
      }
      pm.getLogDataPath()
      await pm.flushRememberedFolderNames?.()
      return { peeked, threw }
    }, PLUGIN_ID)
    expect(state).toEqual({ peeked: null, threw: true })
    await expect.poll(async () => (await rememberedNames(vaultDir))?.log).toBe("Logs")
    expect((await rememberedNames(vaultDir))?.task).toBeUndefined()
    expect(fs.existsSync(path.join(vaultDir, "TaskChute", "Task", "Old task.md"))).toBe(true)
    expect(fs.existsSync(path.join(vaultDir, "TaskChute", "Tasks", "New task.md"))).toBe(true)
  })
})

test.describe("a vault with both spellings, only the singular one holding notes", () => {
  test.use({
    seedVault: {
      "TaskChute/Task/Old task.md": TASK_NOTE,
      "TaskChute/Tasks": null,
    },
  })

  test("uses the singular one, where the notes are", async ({ obsidian }) => {
    const { page, vaultDir } = obsidian
    expect((await folders(page)).task).toBe("TaskChute/Task")
    await expect.poll(async () => (await rememberedNames(vaultDir))?.task).toBe("Task")
  })
})

test.describe("a vault with both spellings and a remembered name", () => {
  test.use({
    seedVault: {
      [settingsFile]: JSON.stringify({ folderNames: { task: "Task" } }),
      "TaskChute/Task/Old task.md": TASK_NOTE,
      "TaskChute/Tasks/New task.md": TASK_NOTE,
    },
  })

  test("keeps the remembered one, though the plural one has notes too", async ({ obsidian }) => {
    const { page, vaultDir } = obsidian
    expect((await folders(page)).task).toBe("TaskChute/Task")
    expect((await rememberedNames(vaultDir))?.task).toBe("Task")
  })
})

test.describe("a vault whose remembered folder is empty while the other holds notes", () => {
  test.use({
    seedVault: {
      [settingsFile]: JSON.stringify({ folderNames: { task: "Tasks" } }),
      "TaskChute/Task/Old task.md": TASK_NOTE,
      "TaskChute/Tasks": null,
    },
  })

  test("moves to the one with the notes and remembers that instead", async ({ obsidian }) => {
    const { page, vaultDir } = obsidian
    expect((await folders(page)).task).toBe("TaskChute/Task")
    await expect.poll(async () => (await rememberedNames(vaultDir))?.task).toBe("Task")
  })
})
