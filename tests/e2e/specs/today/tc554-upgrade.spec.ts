import fs from "node:fs"
import path from "node:path"
import type { Vault } from "obsidian"
import { expect, test } from "../../fixtures"
import { openTaskChute, rowState, taskRow, todayKey } from "../../helpers/aiTask"
import { readJsonFile } from "../../helpers/readJsonFile"

const project = "TaskChute/Projects/Project - Atlas.md"
const note = "TaskChute/Tasks/Prepare report.md"
const normal = "TaskChute/Tasks/Check schedule.md"
const seed = "TaskChute/Tasks/Startup.md"
const output = "tc554-upgrade"
type Timer = { taskPath: string; taskId?: string; noteId?: string; startTime: string; instanceId: string }
type Log = { taskExecutions?: Record<string, (Timer & { project_path?: string })[]> }

test.use({ seedVault: {
  [project]: "---\nstatus: in-progress\n---\n# Atlas\n",
  [seed]: "---\ntags: [task]\ntarget_date: '2050-01-01'\n---\n",
  "TaskChute/Logs": null,
} })

test("tc554-upgrade keeps a running timer across an update after editing another note", async ({ obsidian }) => {
  test.setTimeout(120000)
  const { vaultDir } = obsidian
  const today = await todayKey(obsidian.page)
  const disk = (name: string) => path.join(vaultDir, name)
  const id = (name: string) => /^taskId:\s*["']?([\w-]+)/m.exec(fs.readFileSync(disk(name), "utf8"))?.[1]
  const timers = () => readJsonFile<Timer[]>(disk("TaskChute/Logs/running-task.json"))
  const logs = async () => (await readJsonFile<Log>(disk(`TaskChute/Logs/${today.slice(0, 7)}-tasks.json`))).taskExecutions?.[today] ?? []
  const screenshot = (name: string) => obsidian.page.screenshot({ path: path.join(output, name + ".png") })
  const row = (name: string) => taskRow(obsidian.page, name)
  const folderTimes = async () => {
    const folders = ["/", "TaskChute", "TaskChute/Tasks"]
    const results = await obsidian.page.evaluate(async paths => {
      const { adapter } = window.app.vault as unknown as Vault
      return Promise.all(paths.map(async folder => (await adapter.stat(folder))?.mtime))
    }, folders)
    return folders.map((folder, i) => ({ folder, adapter: results[i], disk: fs.statSync(disk(folder)).mtimeMs }))
  }
  const create = async (name: string) => {
    await obsidian.page.evaluate(async ([file, day]) => {
      const vault = window.app.vault as unknown as { create(path: string, text: string): Promise<unknown> }
      await vault.create(file, `---\ntags: [task]\ntarget_date: "${day}"\nproject: "[[Project - Atlas]]"\n---\n`)
    }, [name, today] as const)
    await obsidian.page.waitForFunction(file =>
      !!(window.app as unknown as { metadataCache: { getCache(path: string): { frontmatter?: unknown } | null } }).metadataCache.getCache(file)?.frontmatter, name)
  }
  const open = async () => {
    await obsidian.page.setViewportSize({ width: 1440, height: 850 })
    await openTaskChute(obsidian.page)
  }
  try {
    await expect.poll(() => id(seed)).toBeTruthy()
    const original = fs.readFileSync(disk(seed), "utf8")
    await create(note)
    await open()
    await expect(row(note).locator(".taskchute-project-name")).toContainText("Atlas")
    await row(note).locator(".play-stop-button").click()
    await expect.poll(() => rowState(row(note))).toBe("running")
    await expect(async () => expect(await timers()).toHaveLength(1)).toPass({ timeout: 10000 })
    const [started] = await timers()
    expect(started.taskPath).toBe(note)
    expect(started.taskId ?? started.noteId ?? id(note)).toBeUndefined()
    const memo = "Meeting notes written while the timer is running"
    const start = Date.parse(started.startTime)
    const beforeEdit = await folderTimes()
    console.log("Folders before edit", beforeEdit, "timer start", start)
    await obsidian.page.evaluate(async ([name, text]) => {
      const vault = window.app.vault as unknown as Vault
      const file = vault.getFileByPath(name)
      if (!file) throw new Error("Other note missing")
      await vault.append(file, text)
    }, [seed, memo] as const)
    const edited = fs.statSync(disk(seed)).mtimeMs
    console.log("Memo saved to", seed, edited, "folders before exit", await folderTimes())
    expect(edited).toBeGreaterThan(start)
    expect(fs.readFileSync(disk(seed), "utf8")).toBe(original + memo)
    expect(id(note)).toBeUndefined()
    expect(await timers()).toEqual([started])
    await screenshot("old-running")
    console.log("Old version, before exit", started, "note birth time", fs.statSync(disk(note)).birthtimeMs)
    console.log("Before exit errors", obsidian.errors)
    await obsidian.reopen()
    console.log("After exit and next launch", obsidian.errors)
    expect(obsidian.vaultDir).toBe(vaultDir)
    await expect.poll(() => id(note)).toBeTruthy()
    await open()
    const after = await folderTimes()
    console.log("Folders after update", after)
    expect(fs.readFileSync(disk(seed), "utf8")).toBe(original + memo)
    console.log("Memo retained in", seed, "timer on", note)
    const rows = obsidian.page.locator(`.taskchute-view-root .task-item[data-task-path="${note}"]`)
    await expect(rows.locator(".play-stop-button.stop")).toHaveCount(1)
    const before = process.env.VERSION === "before"
    console.log("After update", id(note), await timers(), "visible rows", await rows.count())
    await expect(rows).toHaveCount(before ? 2 : 1)
    await screenshot(before ? "before" : "after")
    if (before) return
    for (const time of after) {
      expect(time.adapter).toBeGreaterThan(0)
      if (time.folder !== "/") expect(time.adapter).toBeLessThanOrEqual(start)
      expect(Math.abs(Number(time.adapter) - time.disk)).toBeLessThan(2)
    }
    await expect.poll(timers).toEqual([{ ...started, taskId: id(note) }])
    await expect(row(note).locator(".taskchute-project-name")).toContainText("Atlas")
    await row(note).locator(".play-stop-button.stop").click()
    await expect.poll(() => rowState(row(note))).toBe("done")
    await expect.poll(timers).toEqual([])
    await expect(async () => {
      expect(await logs()).toEqual([expect.objectContaining({ instanceId: started.instanceId, taskPath: note, taskId: id(note), project_path: project })])
    }).toPass({ timeout: 10000 })
    await screenshot("stopped")
    await create(normal)
    await obsidian.page.evaluate(() => window.app.workspace.detachLeavesOfType("taskchute-view"))
    await open()
    await expect.poll(() => rowState(row(normal))).toBe("idle")
    await row(normal).locator(".play-stop-button").click()
    await expect.poll(() => rowState(row(normal))).toBe("running")
    await expect.poll(timers).toEqual([expect.objectContaining({ taskPath: normal })])
    await expect.poll(() => id(normal)).toBeTruthy()
    await screenshot("normal-running")
    await row(normal).locator(".play-stop-button.stop").click()
    await expect.poll(() => rowState(row(normal))).toBe("done")
    await expect.poll(timers).toEqual([])
    await expect.poll(async () => (await logs()).map(run => run.taskPath).sort()).toEqual([normal, note])
    console.log("After both stops", await logs())
    await screenshot("normal-stopped")
  } finally {
    await screenshot("last")
    fs.writeFileSync(path.join(output, "errors.json"), JSON.stringify(obsidian.errors))
  }
})
