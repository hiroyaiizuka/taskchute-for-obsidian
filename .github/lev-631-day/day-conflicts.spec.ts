import fs from "node:fs"
import path from "node:path"
import { test, expect } from "../fixtures"
import { openTaskChute, todayKey, PLUGIN_ID } from "../helpers/aiTask"

const today = new Date().toLocaleDateString("sv-SE")
const month = today.slice(0, 7)
const other = month + (today.endsWith("01") ? "-02" : "-01")
const file = "TaskChute/Logs/" + month + "-state.json"
const before = "TaskChute/Tasks/prior.md"
const after = "TaskChute/Tasks/after.md"
const backup = "TaskChute/Logs/backups/" + month + "/" + new Date().toISOString().replace(/[:.]/g, "-") + ".state.json"
const control = process.env.DAY_CONTROL === "1"

function day(id: string, text: string, deleted = false) {
  return {
    hiddenRoutines: [], duplicatedInstances: [], slotOverrides: {}, orders: {},
    deletedInstances: deleted ? [{ path: before, instanceId: "old", deletionType: "temporary", deletedAt: 1000 }] : [],
    comments: [{ id, text, at: Date.now() - 5000, updatedAt: Date.now() - 5000 }],
  }
}

const seed = (text: string) => JSON.stringify({
  days: { [today]: day("a", "first"), [other]: day("b", text, true) },
  metadata: { version: "1.0" },
})

for (const scenario of ["A", "B", "C"]) test.describe(scenario, () => {
  test.use({ seedVault: {
    [before]: "# prior", [file]: seed("old"), ...(scenario === "B" ? {} : { [backup]: seed("backup") }),
  } })

  test("day comments after overlapping writes", async ({ obsidian }) => {
    const { page, vaultDir } = obsidian
    expect(await todayKey(page)).toBe(today)
    await page.evaluate(async id => {
      const plugin = window.app.plugins.plugins[id]
      plugin.settings.dayCommentsEnabled = true
      plugin.settings.backupIntervalHours = 12
      await plugin.saveSettings()
    }, PLUGIN_ID)
    await openTaskChute(page)
    const win = page.locator(".taskchute-day-comments-window")
    await page.locator(".taskchute-day-comments-button").click()
    await expect(win.locator(".taskchute-comment-text")).toHaveText(["first"])

    await page.evaluate(({ id, file, scenario, today, other }) => {
      const app = window.app
      const service = app.plugins.plugins[id].dayStateService
      const view = app.workspace.getLeavesOfType("taskchute-view")[0].view
      const store = view.dayStateManager
      const marks = window.marks = []
      const waits = window.waits = {}
      const hold = async key => {
        marks.push(key)
        await new Promise(resolve => { waits[key] = resolve })
        marks.push("release " + key)
      }
      const vault = app.vault
      const read = vault.read.bind(vault)
      vault.read = async (f, ...args) => {
        const value = await read(f, ...args)
        if (f.path === file && scenario !== "C" && !marks.includes("read")) await hold("read")
        return value
      }
      const modify = vault.modify.bind(vault)
      vault.modify = async (f, value, ...args) => {
        if (f.path !== file) return modify(f, value, ...args)
        const days = JSON.parse(value).days
        const a = days[today].comments.map(c => c.text).join(",")
        const b = days[other].comments[0].text
        if (scenario === "C" && ["earlier","first"].includes(a)) await hold(a)
        const result = await modify(f, value, ...args)
        marks.push("disk " + a + " " + b + " " + days[other].deletedInstances[0].path)
        return result
      }
      const restore = service.restoreMonth.bind(service)
      service.restoreMonth = (...args) => {
        const done = restore(...args)
        marks.push("restore queued")
        return done
      }
      const rename = store.renameTaskPath.bind(store)
      store.renameTaskPath = async (...args) => {
        marks.push("rename requested")
        await rename(...args)
        marks.push("renamed")
      }
      const persist = store.persist.bind(store)
      store.persist = async (...args) => {
        marks.push("persist")
        await persist(...args)
        marks.push("saved")
      }
    }, { id: PLUGIN_ID, file, scenario, today, other })

    const wait = (key: string, n = 1) => page.waitForFunction(([k, count]) => window.marks.filter(x => x === k).length >= count, [key, n])
    const release = (key: string) => page.evaluate(k => { window.waits[k]() }, key)
    const rename = () => page.evaluate(([from, to]) => window.app.fileManager.renameFile(window.app.vault.getAbstractFileByPath(from), to), [before, after])
    const add = async () => {
      const input = win.locator(".taskchute-day-comments-window__input textarea")
      await input.fill("added")
      await input.press("Enter")
      await wait("persist")
    }
    const edit = async (text: string) => {
      await win.locator(".taskchute-comment-list > li").hover()
      await win.locator(".taskchute-comment-edit").click()
      const input = win.locator("li.is-editing textarea")
      await input.fill(text)
      await input.press("Enter")
      await expect(win.locator(".taskchute-comment-text")).toHaveText([text])
    }
    try {
      if (scenario === "C") {
        await edit("earlier")
        await wait("earlier")
        await edit("edited")
        await wait("persist", 2)
        await win.locator(".taskchute-day-comments-window__close").click()
        await page.locator(".taskchute-view-root .drawer-toggle").click()
        await page.locator('.navigation-nav-item[data-section="log"]').click()
        await page.locator(".taskchute-log-modal .restore-button").click()
        await expect(page.locator(".backup-entry")).toHaveCount(1)
        await page.locator(".backup-entry").click()
        await page.locator(".backup-restore-button").click()
        await page.locator(".backup-confirm-button").click()
        await wait("restore queued")
        await release("earlier")
        await wait("first")
        await wait("saved")
        await release("first")
        await wait("saved", 2)
        await expect(page.locator(".notice", { hasText: "Log data restored successfully" })).toBeVisible()
      } else {
        if (scenario === "A") {
          await rename()
          await wait("read")
          await add()
          await wait("saved")
        } else {
          await add()
          await wait("read")
          await rename()
          await wait("rename requested")
          if (control) await wait("renamed")
        }
        await release("read")
        await wait("renamed")
        await wait("saved")
      }
      const days = JSON.parse(fs.readFileSync(path.join(vaultDir, file), "utf8")).days
      const observed = [days[today].comments.map(c => c.text).sort(), days[other].comments[0].text, days[other].deletedInstances[0].path]
      console.log("DISK", scenario, JSON.stringify(observed))
      if (scenario === "C") expect(observed).toEqual([["edited"], control ? "old" : "backup", before])
      else expect(observed).toEqual([scenario === "A" && control ? ["first"] : ["added","first"], "old", scenario === "B" && control ? before : after])
    } finally {
      console.log("ORDER", scenario, await page.evaluate(() => {
        Object.values(window.waits).forEach(release => release())
        return window.marks
      }))
    }
  })
})
