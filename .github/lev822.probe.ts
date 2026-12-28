import { spawn } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { test as base, expect } from "../../fixtures"
import { PLUGIN_ID } from "../../helpers/aiTask"

const data = ".obsidian/plugins/taskchute-plus/data.json"
const note = "TaskChute/Projects/One.md"
const body = "---\nstatus: todo\n---\n"
const revision = process.env.LEV822_BUILD
if (!["base", "head", "base-measured", "measured"].includes(revision ?? "")) throw Error("unknown build")
const key = "lev822.test.timeline"

type Setting = { projectCommentsEnabled?: boolean; dayCommentsEnabled: boolean; defaultReminderMinutes: number }
const test = base.extend<{ observe: string }>({
  observe: [async ({}, use, info) => {
    const label = info.title.startsWith("off ") ? "off" : "unset"
    const id = `evidence/${revision}-${label}-${info.repeatEachIndex + 1}`
    const fd = fs.openSync(id + ".events", "wx")
    const observer = spawn("./tmp/lev822-observe", [info.outputPath("run", "vault", data)], {
      stdio: ["pipe", fd, "inherit"],
    })
    fs.closeSync(fd)
    const stopped = new Promise(resolve => {
      observer.on("error", () => resolve("spawn error"))
      observer.on("close", code => resolve(code))
    })
    try {
      await use(id)
    } finally {
      observer.stdin?.end()
      const code = await stopped
      fs.appendFileSync(id + ".jsonl", JSON.stringify({ event: "observer", code }) + "\n")
      expect(code).toBe(0)
    }
  }, { auto: true }],
})
test.describe.configure({ timeout: 22000 })

for (const explicit of [false, true]) test.describe(explicit ? "explicit off" : "unset", () => {
  const seed = { defaultReminderMinutes: 37, dayCommentsEnabled: true, ...(explicit ? { projectCommentsEnabled: false } : {}) }
  test.use({ seedVault: { [data]: JSON.stringify(seed), [note]: body } })

  test.afterEach(async ({ obsidian, observe }) => {
    const { page, vaultDir } = obsidian
    const log = (event: string, fields: object) =>
      fs.appendFileSync(observe + ".jsonl", JSON.stringify({ event, ...fields }) + "\n")
    const current = await page.evaluate(([id, storage]) => {
      const s = (window.app.plugins.plugins[id] as { settings: Setting })?.settings
      return {
        phone: document.body.classList.contains("is-phone"), pc: s?.projectCommentsEnabled,
        reminder: s?.defaultReminderMinutes, day: s?.dayCommentsEnabled,
        trace: localStorage.getItem(storage) ?? "",
      }
    }, [PLUGIN_ID, key] as const)
    const { trace, ...live } = current
    const readErrors = obsidian.consoleLines.filter(line => line.includes("failed to read JSON " + data)).length
    if (trace) fs.appendFileSync(observe + ".jsonl", trace)
    log("checked", { ...live, readErrors, errors: obsidian.errors.length, ms: Date.now() })
    const raw = fs.readFileSync(path.join(vaultDir, data), "utf8")
    const intact = fs.readFileSync(path.join(vaultDir, note), "utf8") === body
    log("diskRead", { length: Buffer.byteLength(raw), noteIntact: intact, ms: Date.now() })
    const state = JSON.parse(raw) as Setting
    log("disk", { reminder: state.defaultReminderMinutes, day: state.dayCommentsEnabled, pc: state.projectCommentsEnabled })
    expect(state.defaultReminderMinutes).toBe(37)
    expect(state.dayCommentsEnabled).toBe(true)
    expect(current.phone).toBe(true)
    expect(current.day).toBe(true)
    if (explicit) {
      expect(current.pc).toBe(false)
      expect(state.projectCommentsEnabled).toBe(false)
    }
    expect(intact).toBe(true)
  })

  test((explicit ? "off" : "unset") + " phone at startup", async ({ obsidian, observe }) => {
    const { page } = obsidian
    const events: object[] = []
    page.on("framenavigated", frame => {
      if (frame === page.mainFrame()) events.push({ event: "navigation", ms: Date.now() })
    })
    page.on("console", msg => {
      if (msg.text().includes("failed to read JSON " + data)) events.push({ event: "readError", ms: Date.now() })
    })
    try {
      await page.setViewportSize({ width: 390, height: 844 })
      const us = await page.evaluate(() => {
        const now = Math.round((performance.timeOrigin + performance.now()) * 1000)
        console.log("TRACE822 emulate normal", Date.now())
        ;(window.app as unknown as { emulateMobile(on: boolean): void }).emulateMobile(true)
        return now
      })
      events.push({ event: "phone", us })
      await expect(page.locator("body")).toHaveClass(/is-phone/)
      await page.waitForFunction(id => window.app?.workspace?.layoutReady && !!(window.app.plugins.plugins[id] as {settings: Setting})?.settings, PLUGIN_ID)
      await expect.poll(() => page.evaluate(id =>
        (window.app.plugins.plugins[id] as {settings: Setting}).settings.defaultReminderMinutes, PLUGIN_ID)).toBe(37)
    } finally {
      fs.appendFileSync(observe + ".jsonl", events.map(row => JSON.stringify(row) + "\n").join(""))
    }
  })
})
