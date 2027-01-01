import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { parse } from "yaml"
import { expect, test } from "../../fixtures"
import {
  PLUGIN_ID,
  TASK_FOLDER,
  openTaskChute,
  readRunningTaskPaths,
  rowState,
  taskRow,
  todayKey,
} from "../../helpers/aiTask"
import { readJsonFile } from "../../helpers/readJsonFile"

// Screens other than today's list (the project screen, LEV-424) start and
// stop tasks through the plugin, with or without a TaskChute view open.

type Change = { kind: "start" | "stop" | "reset" } | { kind: "complete"; start: string; stop: string }

async function changeTimer(page: Page, taskPath: string, change: Change): Promise<string> {
  return page.evaluate(
    async ([notePath, wanted, pluginId]) => {
      const app = window.app as unknown as {
        vault: { getAbstractFileByPath(path: string): unknown }
        plugins: {
          plugins: Record<string, { taskChuteViews: { changeTaskTimer(file: unknown, change: unknown): Promise<string> } }>
        }
      }
      const plugin = app.plugins.plugins[pluginId]
      return plugin.taskChuteViews.changeTaskTimer(app.vault.getAbstractFileByPath(notePath), wanted)
    },
    [taskPath, change, PLUGIN_ID] as const,
  )
}

async function createNote(page: Page, title: string, targetDate: string): Promise<string> {
  const taskPath = `${TASK_FOLDER}/${title}.md`
  await page.evaluate(
    async ([folder, file, date]) => {
      const vault = window.app.vault as unknown as {
        getAbstractFileByPath(path: string): unknown
        createFolder(path: string): Promise<unknown>
        create(path: string, data: string): Promise<unknown>
      }
      if (!vault.getAbstractFileByPath(folder)) await vault.createFolder(folder).catch(() => undefined)
      await vault.create(file, `---\ntags:\n  - task\ntarget_date: "${date}"\n---\n`)
    },
    [TASK_FOLDER, taskPath, targetDate] as const,
  )
  await page.waitForFunction((p) => {
    const app = window.app as unknown as { metadataCache: { getCache(path: string): { frontmatter?: unknown } | null } }
    return !!app.metadataCache.getCache(p)?.frontmatter
  }, taskPath)
  return taskPath
}

const openViews = (page: Page) =>
  page.evaluate(() => window.app.workspace.getLeavesOfType("taskchute-view").length)

async function logEntries(vaultDir: string, dateKey: string, taskPath: string) {
  const file = path.join(vaultDir, "TaskChute", "Logs", `${dateKey.slice(0, 7)}-tasks.json`)
  if (!fs.existsSync(file)) return []
  const parsed = await readJsonFile<{
    taskExecutions?: Record<string, Array<{ taskPath?: string; startTime?: string; stopTime?: string }>>
  }>(file)
  return (parsed.taskExecutions?.[dateKey] ?? []).filter((entry) => entry.taskPath === taskPath)
}

test("a task of another day starts, stops, goes on and is undone with no TaskChute view open", async ({ obsidian }) => {
  const { page, vaultDir } = obsidian
  const today = await todayKey(page)
  const taskPath = await createNote(page, "Write landing page", "2099-01-01")
  await page.evaluate(() => window.app.workspace.detachLeavesOfType("taskchute-view"))

  expect(await changeTimer(page, taskPath, { kind: "start" })).toBe("changed")
  expect(await readRunningTaskPaths(vaultDir)).toEqual([taskPath])
  await expect.poll((): unknown => {
    const note = fs.readFileSync(path.join(vaultDir, taskPath), "utf8")
    const parts = note.split(/^---\r?$/m)
    return parts.length >= 3 ? parse(parts[1]) : null
  }).toMatchObject({
    target_date: today,
    tags: ["task"],
  })
  expect(await changeTimer(page, taskPath, { kind: "start" })).toBe("unchanged")

  expect(await changeTimer(page, taskPath, { kind: "stop" })).toBe("changed")
  expect(await readRunningTaskPaths(vaultDir)).toEqual([])
  const entryCount = async () => (await logEntries(vaultDir, today, taskPath)).length
  await expect.poll(entryCount, { timeout: 20_000 }).toBe(1)

  expect(await changeTimer(page, taskPath, { kind: "start" })).toBe("changed")
  expect(await readRunningTaskPaths(vaultDir)).toEqual([taskPath])
  // The log is written a moment after the change, also when its view is gone.
  await expect.poll(entryCount, { timeout: 20_000 }).toBe(0)

  expect(await changeTimer(page, taskPath, { kind: "reset" })).toBe("changed")
  expect(await readRunningTaskPaths(vaultDir)).toEqual([])
  // The views it worked in are gone again.
  expect(await openViews(page)).toBe(0)

  await openTaskChute(page)
  await expect.poll(() => rowState(taskRow(page, taskPath))).toBe("idle")
})

test("an open list of today shows what another screen changed", async ({ obsidian }) => {
  const { page, vaultDir } = obsidian
  const today = await todayKey(page)
  const taskPath = await createNote(page, "Call the printer", today)
  await openTaskChute(page)
  const state = () => rowState(taskRow(page, taskPath))
  await expect.poll(state).toBe("idle")

  expect(await changeTimer(page, taskPath, { kind: "start" })).toBe("changed")
  await expect.poll(state).toBe("running")
  expect(await openViews(page)).toBe(1)
  expect(await changeTimer(page, taskPath, { kind: "reset" })).toBe("changed")
  await expect.poll(state).toBe("idle")

  expect(await changeTimer(page, taskPath, { kind: "complete", start: "00:00", stop: "00:01" })).toBe("changed")
  await expect.poll(state).toBe("done")
  await expect
    .poll(() => logEntries(vaultDir, today, taskPath), { timeout: 20_000 })
    .toMatchObject([{ startTime: "00:00:00", stopTime: "00:01:00" }])
})
