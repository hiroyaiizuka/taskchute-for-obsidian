import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import {
  PLUGIN_ID,
  TASK_FOLDER,
  readRunningTaskPaths,
  todayKey,
} from "../../helpers/aiTask"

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

test("probe: the note is whole after a start with no TaskChute view open", async ({ obsidian }) => {
  const { page, vaultDir } = obsidian
  const today = await todayKey(page)
  const taskPath = await createNote(page, "Write landing page", "2099-01-01")
  await page.evaluate(() => window.app.workspace.detachLeavesOfType("taskchute-view"))
  await page.evaluate((target) => {
    const log: string[] = []
    ;(window as unknown as { probe: string[] }).probe = log
    const adapter = window.app.vault.adapter as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>
    for (const name of ["write", "process"]) {
      const original = adapter[name].bind(adapter)
      adapter[name] = async (...args: unknown[]) => {
        if (args[0] !== target) return original(...args)
        const stack = (new Error().stack ?? "").split("\n").slice(2, 9).map((line) => line.trim().slice(0, 90)).join(" < ")
        log.push(`${Date.now()} ${name} begins ${stack}`)
        try {
          return await original(...args)
        } finally {
          log.push(`${Date.now()} ${name} ends`)
        }
      }
    }
  }, taskPath)
  expect(await changeTimer(page, taskPath, { kind: "start" })).toBe("changed")
  const returned = Date.now()
  expect(await readRunningTaskPaths(vaultDir)).toEqual([taskPath])
  const file = path.join(vaultDir, taskPath)
  const seen: string[] = []
  let last: string | null = null
  while (Date.now() - returned < 1500) {
    const text = fs.readFileSync(file, "utf8")
    if (text !== last) seen.push(`+${Date.now() - returned}ms ${JSON.stringify(text)}`)
    last = text
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
  const calls = await page.evaluate(() => (window as unknown as { probe: string[] }).probe)
  console.log(`PROBE ${JSON.stringify({ empty: seen.filter((line) => line.endsWith('""')).length, returned, seen, calls })}`)
  expect(last).toContain(today)
  expect(last).toContain("- task")
})
