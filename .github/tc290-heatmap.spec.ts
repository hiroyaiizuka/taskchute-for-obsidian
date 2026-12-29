import fs from "node:fs"
import path from "node:path"
import { createHash } from "node:crypto"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { openTaskChute } from "../../helpers/aiTask"
import { mark, position } from "../../obsidian/record"

const year = 2025
const march = "2025-03-01"
const june = "2025-06-01"
const current = "TaskChute/Logs/heatmap/2025/yearly-heatmap.json"
const hidden = "TaskChute/Logs/.heatmap/2025/yearly-heatmap.json"
const month = "TaskChute/Logs/2025-06-tasks.json"
const kept = { totalTasks: 2, completedTasks: 1, procrastinatedTasks: 1, completionRate: 0.5 }
const added = { totalTasks: 1, completedTasks: 1, procrastinatedTasks: 0, completionRate: 1 }
const annual = JSON.stringify({ year, days: { [march]: kept }, metadata: { version: "1.0" } })
const monthly = JSON.stringify({ dailySummary: { [june]: added }, taskExecutions: {} })

function snapshot(dir: string) {
  function file(key: string) {
    const name = path.join(dir, key)
    if (!fs.existsSync(name)) return null
    const bytes = fs.readFileSync(name)
    const raw = bytes.toString("utf8")
    let values: Record<string, unknown> | null = null
    try {
      const parsed = JSON.parse(raw)
      values = (key === month ? parsed.dailySummary : parsed.days) ?? null
    } catch { /* Keep the actual bytes in the observation. */ }
    return { bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex"), raw, values }
  }
  return { current: file(current), hidden: file(hidden), month: file(month) }
}

async function openLog(page: Page) {
  mark("open-tasks")
  await openTaskChute(page)
  mark("open-menu")
  await page.locator(".taskchute-view-root .drawer-toggle").click()
  mark("open-log")
  await page.locator('.navigation-nav-item[data-section="log"]').click()
  mark("wait-log")
  const log = page.locator(".taskchute-log-modal")
  await expect(log.locator('.heatmap-cell[data-selected="true"]')).toHaveCount(1)
  await expect(log.locator(".year-selector")).not.toHaveValue(String(year))
  await expect(log.locator('.year-selector option[value="2025"]')).toHaveCount(1)
}

// Observe the application's own calls. Return the original value or Promise,
// never a substitute. The independent probe runs outside the observation hooks.
async function pick(page: Page, dir: string, source: string, insert: boolean) {
  mark("pick-prepare")
  return page.evaluate(async ({ dir, source, insert, current, hidden, month, annual, march, june, year, record }) => {
    const req = (window as unknown as { require: NodeRequire }).require
    const disk = req("fs") as typeof import("node:fs")
    const vault = window.app.vault as unknown as {
      getAbstractFileByPath(key: string): unknown
      adapter: { basePath: string; exists(key: string): Promise<boolean> }
    }
    if (vault.adapter.basePath !== dir || new Date().getFullYear() <= year) throw Error("Unexpected vault or year")
    let step = "pick-prepare"
    // Same lines as mark(), written here because the whole pick is one evaluate().
    const mark = (next: string) => {
      const ms = Date.now()
      const line = (event: string, name: string) => JSON.stringify({
        event, case: record.case, window: record.window, step: name, time: new Date(ms).toISOString(), ms }) + "\n"
      disk.appendFileSync(record.file, line("end", step) + line("start", next))
      step = next
    }
    const version = String(req("electron").ipcRenderer.sendSync("version"))
    const select = document.querySelector<HTMLSelectElement>(".taskchute-log-modal .year-selector")!
    const traces: { op: string; key: string; result: string | boolean }[] = []
    const restore: (() => void)[] = []
    function observe(obj: object, method: string, op: string) {
      const original = Reflect.get(obj, method)
      const prior = Object.getOwnPropertyDescriptor(obj, method)
      if (typeof original !== "function") throw Error("Missing observer target " + op)
      const hook = function(this: unknown, ...args: unknown[]) {
        const key = typeof args[0] === "string" ? args[0] : (args[0] as { path?: string } | null)?.path
        if (!key || ![current, hidden, month].includes(key)) return Reflect.apply(original, this, args)
        const event = { op, key, result: "pending" as string | boolean }
        traces.push(event)
        try {
          const result = Reflect.apply(original, this, args)
          if (op === "lookup") event.result = result === null ? "absent" : result ? "indexed" : "unknown"
          else void Promise.resolve(result).then(value => {
            event.result = typeof value === "boolean" ? value : "resolved"
          }, () => { event.result = "rejected" })
          return result
        } catch (error) {
          event.result = "threw"
          throw error
        }
      }
      if (!Reflect.set(obj, method, hook) || Reflect.get(obj, method) !== hook) throw Error("Cannot observe " + op)
      restore.push(() => {
        if (prior) Object.defineProperty(obj, method, prior)
        else Reflect.deleteProperty(obj, method)
      })
    }
    // An exclusive disk create and the change event share one renderer turn.
    // The watcher is left running. A missed window is recorded, not simulated.
    mark("pick-insert")
    if (insert) disk.writeFileSync(dir + "/" + current, annual, { flag: "wx" })
    const read = (key: string) => disk.existsSync(dir + "/" + key) ? disk.readFileSync(dir + "/" + key, "utf8") : null
    const before = { current: read(current), hidden: read(hidden), month: read(month) }
    const absent = vault.getAbstractFileByPath(source) === null
    const probe = Promise.resolve(vault.adapter.exists(source)).catch(() => "rejected")
    try {
      observe(vault, "getAbstractFileByPath", "lookup")
      for (const method of ["create", "modify", "read"]) observe(vault, method, method)
      for (const method of ["exists", "read", "write"]) observe(vault.adapter, method, "adapter." + method)
      mark("pick-select")
      select.value = String(year)
      select.dispatchEvent(new Event("change", { bubbles: true }))
      mark("pick-wait-render")
      const frame = () => new Promise<void>(done => requestAnimationFrame(() => done()))
      const cell = (day: string) => document.querySelector<HTMLElement>('.taskchute-log-modal .heatmap-cell[data-date="' + day + '"]')
      const deadline = performance.now() + 15000
      while ((!cell(june) || document.querySelector(".taskchute-log-modal .heatmap-loading")) && performance.now() < deadline) await frame()
      await frame()
      await frame()
      return { version, before, absent, exists: await probe, traces,
        cells: { march: cell(march)?.dataset.level ?? null, june: cell(june)?.dataset.level ?? null } }
    } finally {
      for (const undo of restore.reverse()) undo()
    }
  }, { dir, source, insert, current, hidden, month, annual, march, june, year, record: position() })
}

for (const name of ["visible", "hidden"] as const) {
  const visible = name === "visible"
  const source = visible ? current : hidden
  test.describe(visible ? "existing visible year" : "hidden legacy year", () => {
    const seed: Record<string, string | null> = { [month]: monthly }
    if (visible) seed["TaskChute/Logs/heatmap/2025"] = null
    else seed[hidden] = annual
    test.use({ seedVault: seed })

    test("the year and month retain their days across a restart", async ({ obsidian }) => {
      const dir = process.env.TC290_DIR!
      const side = process.env.TC290_SIDE
      const { vaultDir } = obsidian
      const record = (stage: string, data: object) => fs.appendFileSync(path.join(dir, name + ".jsonl"),
        JSON.stringify({ stage, name, side, commit: process.env.TC290_COMMIT, ...data }) + "\n")
      record("input", { current, hidden, month, annual, monthly })
      await openLog(obsidian.page)
      mark("read-files")
      const initial = snapshot(vaultDir)
      record("initial", initial)
      expect(initial.current).toBeNull()
      expect(initial.hidden?.raw ?? null).toBe(visible ? null : annual)
      expect(initial.month?.raw).toBe(monthly)

      const first = await pick(obsidian.page, vaultDir, source, visible)
      mark("read-files-after-pick")
      const after = snapshot(vaultDir)
      record("first", { first, after })
      await obsidian.reopen()
      await openLog(obsidian.page)
      mark("read-files")
      const restarted = snapshot(vaultDir)
      record("restarted", restarted)
      const again = await pick(obsidian.page, vaultDir, source, false)
      mark("read-files-after-pick")
      const final = snapshot(vaultDir)
      record("again", { again, final })

      mark("assertions")
      const lookup = first.traces.find(t => t.key === source && t.op === "lookup")
      const unindexed = first.before[visible ? "current" : "hidden"] === annual &&
        first.absent && lookup?.result === "absent"
      const exists = first.traces.find(t => t.key === source && t.op === "adapter.exists")?.result ?? "not called"
      const writes = first.traces.filter(t => ["modify", "create", "adapter.write"].includes(t.op))
      record("summary", { mode: side === "head" ? "check" : "control", unindexed,
        productExists: exists, independentExists: first.exists, writes,
        unchangedAtFirst: after.current?.raw === annual,
        marchAtFirst: after.current?.values?.[march] ?? null, marchAtEnd: final.current?.values?.[march] ?? null,
        juneAtEnd: final.current?.values?.[june] ?? null, firstCells: first.cells, finalCells: again.cells })
      expect(first.version).toBe("1.13.7")
      expect(again.version).toBe(first.version)
      expect(unindexed, "Unindexed condition not established").toBe(true)
      expect(first.exists).toBe(true)
      expect(first.before.month).toBe(monthly)
      expect(first.traces).toContainEqual({ op: "read", key: month, result: "resolved" })
      expect(first.before.current).toBe(visible ? annual : null)
      expect(first.before.hidden).toBe(visible ? null : annual)
      for (const state of [after, restarted, final]) {
        expect(state.month?.raw).toBe(monthly)
        expect(state.hidden?.raw ?? null).toBe(visible ? null : annual)
      }
      expect(again.before.current).toBe(restarted.current?.raw ?? null)
      expect(again.before.hidden).toBe(visible ? null : annual)
      expect(again.before.month).toBe(monthly)
      expect(first.cells.june).toBe("4")
      expect(again.cells.june).toBe("4")
      if (side === "base") return // Observation only. Never infer recovery from a green control.
      expect(side).toBe("head")
      expect(exists).toBe(true)
      const merged = { [march]: kept, [june]: added }
      expect(again.traces).toContainEqual({ op: "read", key: current, result: "resolved" })
      if (visible) {
        expect(writes).toEqual([])
        expect(after.current?.raw).toBe(annual)
        expect(restarted.current?.raw).toBe(annual)
        expect(again.traces.find(t => t.key === current && t.op === "lookup")?.result).toBe("indexed")
      } else {
        expect(first.traces).toContainEqual({ op: "adapter.read", key: hidden, result: "resolved" })
        expect(first.traces).toContainEqual({ op: "create", key: current, result: "resolved" })
        expect(writes.every(t => t.key === current && t.op !== "modify")).toBe(true)
        expect(first.cells.march).toBe("2")
        expect(after.current?.values).toEqual(merged)
        expect(restarted.current?.raw).toBe(after.current?.raw)
        expect(final.current?.raw).toBe(after.current?.raw)
      }
      expect(again.cells.march).toBe("2")
      expect(final.current?.values).toEqual(merged)
      expect(JSON.parse(final.current!.raw).year).toBe(year)
    })
  })
}
