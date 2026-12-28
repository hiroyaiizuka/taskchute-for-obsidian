import { spawn } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { expect, test } from "../../fixtures"
import { launchObsidian, type ObsidianSession } from "../../obsidian/launch"
import { PLUGIN_ID } from "../../obsidian/paths"

const dir = `.obsidian/plugins/${PLUGIN_ID}`
const main = `${dir}/data.json`
const copy = `${dir}/data-backup.json`
const note = "TaskChute/Projects/One.md"
const body = "---\nstatus: todo\n---\n"
const saved = { defaultReminderMinutes: 37, dayCommentsEnabled: true, projectCommentsEnabled: false }
const expected = { minutes: 37, today: true, project: false }
type Values = Partial<typeof saved>
type Event = { file: string; kind: string; size: number; folders?: boolean }

function values(settings: Values | undefined) {
  if (!settings) return null
  return { minutes: settings.defaultReminderMinutes, today: settings.dayCommentsEnabled, project: settings.projectCommentsEnabled }
}

for (const backed of [true, false]) {
  const label = backed ? "copy" : "neither"
  test("zero-byte startup " + label, async ({ home }, info) => {
    if (!home || !process.env.TASKCHUTE_E2E_OBSIDIAN) throw Error("isolated launch required")
    const workDir = info.outputPath("run")
    const prefix = "evidence/" + label
    const eventFile = prefix + ".jsonl"
    const fd = fs.openSync(eventFile, "wx")
    const observer = spawn("python3", [".github/lev822.recovery.py", path.join(workDir, "vault", dir)], {
      stdio: ["pipe", fd, "inherit"],
    })
    fs.closeSync(fd)
    const stopped = new Promise(resolve => {
      observer.on("error", () => resolve("observer error"))
      observer.on("close", code => resolve(code))
    })
    const report: Record<string, unknown> = { label }
    let session: ObsidianSession | undefined
    try {
      session = await launchObsidian({
        workDir, home, language: "en",
        obsidianExecutable: process.env.TASKCHUTE_E2E_OBSIDIAN,
        ldLibraryPath: process.env.TASKCHUTE_E2E_LD_LIBRARY_PATH ?? "",
        appAsar: process.env.TASKCHUTE_E2E_APP_ASAR ?? "",
        seedVault: { [main]: "", [note]: body, ...(backed ? { [copy]: JSON.stringify(saved) } : {}) },
      })
      const { page, vaultDir } = session
      const notice = page.locator(".notice", { hasText: backed ? "restored from the saved copy" : "TaskChute has not started" })
      await expect(notice).toBeVisible()
      report.notice = backed ? "restored" : "stopped"
      report.noticeMs = Date.now()
      const live = await page.evaluate(id => {
        const plugin = window.app.plugins.plugins[id] as {
          settings?: Values; settingsFile: { loadedFrom: string; readAgain: boolean }
        }
        const s = plugin.settings
        return {
          source: plugin.settingsFile.loadedFrom, readAgain: plugin.settingsFile.readAgain,
          command: (id + ":open-taskchute-view") in window.app.commands.commands,
          settings: s ? { minutes: s.defaultReminderMinutes, today: s.dayCommentsEnabled, project: s.projectCommentsEnabled } : null,
        }
      }, PLUGIN_ID)
      report.live = live
      if (backed) {
        await page.evaluate(id => window.app.commands.executeCommandById(id + ":open-taskchute-view"), PLUGIN_ID)
        await expect(page.locator(".taskchute-view-root")).toBeVisible()
        report.screen = "task list"
        report.reread = await page.evaluate(async id => {
          const plugin = window.app.plugins.plugins[id] as { loadData(): Promise<Values | undefined> }
          const s = await plugin.loadData()
          return { minutes: s?.defaultReminderMinutes, today: s?.dayCommentsEnabled, project: s?.projectCommentsEnabled }
        }, PLUGIN_ID)
      } else {
        await expect(notice.getByRole("button", { name: "Start with the default settings" })).toBeVisible()
        report.screen = "choice not pressed"
      }
      const read = (file: string) => {
        const p = path.join(vaultDir, file)
        if (!fs.existsSync(p)) return "absent"
        const raw = fs.readFileSync(p, "utf8")
        if (!raw) return "empty"
        return values(JSON.parse(raw) as Values)
      }
      report.main = read(main)
      report.copy = read(copy)
      report.noteIntact = fs.readFileSync(path.join(vaultDir, note), "utf8") === body
      report.checkedMs = Date.now()
    } finally {
      if (session) {
        await session.close()
        const intended = session.errors.filter(line =>
          line.startsWith("[error] failed to read JSON " + main + " SyntaxError: Unexpected end of JSON input"))
        report.expectedReadErrors = intended.length
        report.otherErrors = session.errors.length - intended.length
      }
      observer.stdin?.end()
      report.observer = await stopped
      fs.writeFileSync(prefix + ".json", JSON.stringify(report, null, 2))
    }

    const events = fs.readFileSync(eventFile, "utf8").trim().split("\n").map(line => JSON.parse(line) as Event)
    const writes = events.filter(e => e.kind === "closeWrite")
    expect(report.observer).toBe(0)
    expect(report.expectedReadErrors).toBeGreaterThan(0)
    expect(report.otherErrors).toBe(0)
    expect(report.noteIntact).toBe(true)
    expect(report.live).toMatchObject({ source: label, readAgain: true, command: backed })
    expect(events.some(e => e.kind === "attach" && e.file === "main" && e.size === 0)).toBe(true)
    expect(events.filter(e => ["overflow", "ignored", "move", "delete"].includes(e.kind))).toEqual([])
    if (backed) {
      expect(report.live).toMatchObject({ settings: expected })
      expect(report.reread).toEqual(expected)
      expect(report.main).toEqual(expected)
      expect(report.copy).toEqual(expected)
      expect(events.some(e => e.kind === "attach" && e.file === "copy" && e.size > 0)).toBe(true)
      expect(writes.slice(0, 4).map(e => e.file)).toEqual(["main", "copy", "copy", "main"])
      expect(writes[3].folders).toBe(true)
      for (const write of writes) expect(write).toMatchObject(expected)
    } else {
      expect(report.main).toBe("empty")
      expect(report.copy).toBe("absent")
      expect(events.filter(e => e.kind === "modify" || e.kind === "closeWrite")).toEqual([])
      expect(events.filter(e => e.kind === "stop").map(e => e.size)).toEqual([0, -1])
    }
  })
}
