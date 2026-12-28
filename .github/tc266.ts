import fs from "node:fs"
import path from "node:path"
import { once } from "node:events"
import { spawn, execFileSync } from "node:child_process"
import { test, expect } from "../../fixtures"
import { launchObsidian, type ObsidianSession } from "../../obsidian/launch"
import { PLUGIN_ID } from "../../obsidian/paths"

const file = ".obsidian/plugins/taskchute-plus/data.json"
const project = "TaskChute/Projects/One.md"
const review = "TaskChute/Review/One.md"
const initial = { defaultReminderMinutes: 37, dayCommentsEnabled: true }
const notes = { [project]: "---\nstatus: todo\n---\n", [review]: "Sample review\n" }

type Settings = typeof initial & { projectCommentsEnabled?: boolean } & { folderNames?: { review?: string } }
type Row = { old: boolean; event: string; insideFlush?: boolean; dirty?: boolean; allowed?: boolean;
  disposed?: boolean; review?: boolean; leaving?: boolean; done?: boolean }
const traceKey = "tc266.guard"

for (const version of ["before", "after", "combined"]) for (const mode of ["held", "natural", "plain"]) {
  const combined = version === "combined"
  const seed = combined ? { ...initial, projectCommentsEnabled: false } : initial
  const expected = { minutes: 37, today: true, project: combined ? false : undefined }
  const label = version + "-" + mode
  test("folder exit " + label, async ({ home }, info) => {
    const root = process.env.TC266_CANDIDATES
    const obsidianExecutable = process.env.TASKCHUTE_E2E_OBSIDIAN
    if (!root || !home || !obsidianExecutable) throw Error("isolated runner required")
    process.env.TASKCHUTE_E2E_PLUGIN_DIR = path.join(root, label)
    const prefix = "evidence/" + label
    const workDir = info.outputPath("run")
    const fd = fs.openSync(prefix + ".events", "wx")
    const watch = spawn("./tmp/tc266-observe", [path.join(workDir, "vault", file)], { stdio: ["pipe", fd, "inherit"] })
    fs.closeSync(fd)
    const stopped = new Promise(resolve => {
      watch.on("error", () => resolve("start error"))
      watch.on("close", code => resolve(code))
    })
    const report: Record<string, unknown> = { label }
    let session: ObsidianSession | undefined
    let stopRecording: undefined | (() => Promise<void>)
    let trace: Row[] = []
    try {
      session = await launchObsidian({
        workDir, home, language: "en", obsidianExecutable,
        ldLibraryPath: process.env.TASKCHUTE_E2E_LD_LIBRARY_PATH ?? "",
        appAsar: process.env.TASKCHUTE_E2E_APP_ASAR ?? "",
        seedVault: { ...notes, [file]: JSON.stringify(seed) },
      })
      const { page, vaultDir } = session
      await page.setViewportSize({ width: 390, height: 844 })
      if (mode === "held") {
        await page.waitForFunction(key => localStorage.getItem(key)?.includes('"event":"held"'), traceKey)
        if (!combined) {
          const xdo = (...args: string[]) => execFileSync("xdotool", args, { encoding: "utf8" }).trim()
          const id = xdo("search", "--onlyvisible", "--class", "obsidian").split("\n").at(-1)!
          if (!/^\d+$/.test(id)) throw Error("No capture window")
          xdo("windowmove", id, "0", "0", "windowsize", id, "390", "844", "windowfocus", id, "mousemove", "900", "850")
          const record = spawn("ffmpeg", ["-loglevel","error","-progress","pipe:1","-f","x11grab","-draw_mouse","0",
            "-framerate","30","-video_size","390x844","-i",process.env.DISPLAY+"+0,0","-c:v","libx264","-preset","ultrafast",
            "-crf","13","-pix_fmt","yuv420p",prefix+".mp4"], { stdio:["pipe","pipe","inherit"] })
          const closed = once(record, "close")
          stopRecording = async () => {
            record.stdin.end("q")
            report.encoder = (await closed)[0]
          }
          await Promise.race([once(record.stdout,"data"), closed.then(() => { throw Error("capture stopped") })])
          report.filmMs = Date.now()
        }
      }
      report.switchUs = await page.evaluate(() => {
        const us = Math.round((performance.timeOrigin + performance.now()) * 1000)
        ;(window.app as unknown as { emulateMobile(on: boolean): void }).emulateMobile(true)
        return us
      })
      await expect(page.locator("body")).toHaveClass(/is-phone/)
      await page.waitForFunction(id => window.app?.workspace?.layoutReady && !!(window.app.plugins.plugins[id] as { settings: Settings })?.settings, PLUGIN_ID)
      report.phoneMs = Date.now()
      try {
        await page.evaluate(id => {
          window.app.setting.open()
          window.app.setting.openTabById(id)
        }, PLUGIN_ID)
        const row = (name: string, target = page) =>
          target.locator(".setting-item").filter({ has: target.getByText(name, { exact: true }) })
        let prefs = page
        await expect.poll(async () => {
          for (const p of page.context().pages()) {
            if (await row("Advanced settings", p).first().isVisible()) {
              prefs = p
              return true
            }
          }
          return false
        }).toBe(true)
        await row("Advanced settings", prefs).click()
        const number = row("Default reminder time (minutes)", prefs).locator("input")
        const today = row("Comments for the day", prefs).locator(".checkbox-container")
        const projectToggle = row("Show comments in the project list", prefs).locator(".checkbox-container")
        for (const control of (combined ? [number, today, projectToggle] : [number, today])) {
          await control.scrollIntoViewIfNeeded()
          await expect(control).toBeVisible()
        }
        report.screen = {
          minutes: Number(await number.inputValue()),
          today: await today.evaluate(el => el.classList.contains("is-enabled")),
          project: combined ? await projectToggle.evaluate(el => el.classList.contains("is-enabled")) : undefined,
        }
        if (stopRecording) {
          await number.evaluate(el => el.scrollIntoView({block:"center"}))
          await prefs.screenshot({path:prefix+"-minutes.png"})
          await today.evaluate(el => el.scrollIntoView({block:"center"}))
          await prefs.screenshot({path:prefix+"-today.png"})
        }
      } finally {
        report.app = await page.evaluate(async id => {
          const plugin = window.app.plugins.plugins[id] as { settings: Settings; loadData(): Promise<Settings> }
          const values = (s: Settings) => ({
            minutes: s?.defaultReminderMinutes, today: s?.dayCommentsEnabled,
            project: s?.projectCommentsEnabled, review: s?.folderNames?.review === "Review",
          })
          return { live: values(plugin.settings), reread: values(await plugin.loadData()) }
        }, PLUGIN_ID)
        const raw = fs.readFileSync(path.join(vaultDir, file), "utf8")
        report.bytes = Buffer.byteLength(raw)
        report.notes = Object.entries(notes).every(([name, body]) => fs.readFileSync(path.join(vaultDir, name), "utf8") === body)
        report.copyAbsent = !fs.existsSync(path.join(vaultDir, path.dirname(file), "data-backup.json"))
        const s = JSON.parse(raw) as Settings
        report.disk = { minutes: s.defaultReminderMinutes, today: s.dayCommentsEnabled, project: s.projectCommentsEnabled, review: s.folderNames?.review === "Review" }
      }
    } finally {
      if (stopRecording) await stopRecording()
      if (session) {
        const rows = await session.page.evaluate(key => localStorage.getItem(key), traceKey).catch(() => null)
        if (rows) {
          fs.writeFileSync(prefix + ".jsonl", rows)
          trace = rows.trim().split("\n").map(line => JSON.parse(line) as Row)
        }
        await session.close()
        report.errors = session.errors.length
        report.emptyRead = session.errors.filter(e => e.includes(file) && e.includes("Unexpected end")).length
        report.illegal = session.errors.filter(e => e.includes("illegal access")).length
      }
      watch.stdin?.end()
      report.observer = await stopped
      fs.writeFileSync(prefix + ".json", JSON.stringify(report, null, 2))
    }
    if (stopRecording) expect(report.encoder).toBe(0)
    expect(report.observer).toBe(0)
    if (mode === "plain") expect(trace).toHaveLength(0)
    else {
      const old = trace.filter(e => e.old)
      const exit = old.findIndex(e => e.event === "beforeunload")
      expect(exit).toBeGreaterThanOrEqual(0)
      expect(trace.some(e => !e.old && e.event === "loadData.end" && e.done)).toBe(true)
      const late = old.slice(exit + 1)
      const writes = late.filter(e => e.event === "saveData" && e.insideFlush)
      if (mode === "held") {
        expect(old.slice(0, exit).some(e => e.event === "held" && e.dirty && e.review)).toBe(true)
        expect(late.find(e => e.event === "flush")).toMatchObject({ dirty: true, allowed: true, disposed: false, review: true })
        if (version === "before") expect(writes.length).toBeGreaterThan(0)
        else expect(late.find(e => e.event === "flush")).toMatchObject({ leaving: true })
      }
      if (version !== "before") expect(writes).toHaveLength(0)
    }
    const full = { ...expected, review: true }
    expect(report.app).toEqual({ live: full, reread: full })
    expect(report.disk).toEqual(full)
    expect(report.screen).toEqual(expected)
    expect(report.notes).toBe(true)
    expect(report.copyAbsent).toBe(true)
    expect(report.errors).toBe(0)
  })
}
