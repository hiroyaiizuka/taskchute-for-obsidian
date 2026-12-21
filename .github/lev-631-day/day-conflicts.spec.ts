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
const intermediate = process.env.DAY_CONTROL === "2"
const syncControl = process.env.DAY_CONTROL === "3"
const faultControl = process.env.DAY_CONTROL === "4"

function day(id: string, text: string, deleted = false) {
  return {
    hiddenRoutines: [], duplicatedInstances: [], slotOverrides: {}, orders: {},
    deletedInstances: deleted ? [{ path: before, instanceId: "old", deletionType: "temporary", deletedAt: 1000 }] : [],
    comments: [{ id, text, at: Date.now() - 5000, updatedAt: Date.now() - 5000 }],
  }
}

const seed = (text: string, hidden = false) => JSON.stringify({
  days: { [today]: day("a", "first"), [other]: { ...day("b", text, true), hiddenRoutines: hidden ? [{path:before,instanceId:null,hiddenAt:1000}] : [] } },
  metadata: { version: "1.0" },
})

const boundaries = ["late", "early", "ok", "submit0", "submit1", "import-read", "import-write"]
const initial = ["A", "B", "C"]
const sync = ["import-rename", "import-later"]
const notifications = ["import-failed", "import-other", "import-more", "import-replaced"]
for (const scenario of faultControl ? ["C", ...notifications] : syncControl ? sync : intermediate ? boundaries : control ? initial : [...initial, ...boundaries, ...sync, ...notifications]) test.describe(scenario, () => {
  test.use({ seedVault: {
    [before]: "# prior", [file]: seed("old", scenario === "import-rename"), ...(scenario === "B" ? {} : { [backup]: seed("backup") }),
  } })

  test("day comments after overlapping writes", async ({ obsidian }) => {
    const { page, vaultDir } = obsidian
    const retry = ["late", "early", "ok"].includes(scenario)
    const fault = notifications.includes(scenario)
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

    await page.evaluate(({ id, file, scenario, today, other, retry }) => {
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
      let failed = false
      const failure = new Error("LEV631 injected save failure")
      if (retry) {
        const clear = store.clear.bind(store)
        store.clear = (...args) => {
          marks.push("clear")
          return clear(...args)
        }
        const logs = view.executionLogService
        const reconcile = logs.ensureReconciled.bind(logs)
        logs.ensureReconciled = async (...args) => {
          if (scenario === "late" && marks.includes("first") && !marks.includes("reload")) await hold("reload")
          return reconcile(...args)
        }
      }
      const read = vault.read.bind(vault)
      vault.read = async (f, ...args) => {
        const value = await read(f, ...args)
        if (f.path === file && ["A","B"].includes(scenario) && !marks.includes("read")) await hold("read")
        return value
      }
      const modify = vault.modify.bind(vault)
      vault.modify = async (f, value, ...args) => {
        if (f.path !== file) return modify(f, value, ...args)
        const days = JSON.parse(value).days
        const a = days[today].comments.map(c => c.text).join(",")
        const b = days[other].comments[0].text
        if ((scenario === "C" || retry) && ["earlier","first"].includes(a)) await hold(a)
        if (retry && a === "edited" && scenario !== "ok" && !failed) {
          failed = true
          await hold("failing")
          throw failure
        }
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
        try {
          await persist(...args)
        } catch (error) {
          if (error === failure) marks.push("rejected")
          throw error
        }
        marks.push("saved")
      }
    }, { id: PLUGIN_ID, file, scenario, today, other, retry })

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
      await expect(input).toBeFocused()
      await input.fill(text)
      await expect(input).toHaveValue(text)
      console.log("EDITOR", scenario, await input.inputValue())
      await input.press("Enter")
      await expect(win.locator(".taskchute-comment-text")).toHaveText([text])
    }
    try {
      if (scenario.startsWith("submit")) {
        await page.evaluate(async ({ file, before, after, today, scenario }) => {
          const app = window.app
          const view = app.workspace.getLeavesOfType("taskchute-view")[0].view
          const read = app.vault.read.bind(app.vault)
          const raw = await read(app.vault.getAbstractFileByPath(file))
          const gate = Promise.withResolvers()
          app.vault.read = (f, ...args) => {
            if (f.path !== file) return read(f, ...args)
            app.vault.read = read
            window.marks.push("gate")
            return gate.promise
          }
          const renaming = view.dayStateManager.renameTaskPath(before, after)
          if (!window.marks.includes("gate")) throw new Error("missing read")
          const submit = view.dayStateManager.addCommentTo(today, { text: "added" })
          if (scenario === "submit1") await Promise.resolve()
          gate.resolve(raw)
          await Promise.all([renaming, submit])
        }, { file, before, after, today, scenario })
        await wait("saved")
      } else if (scenario.startsWith("import-")) {
        await page.evaluate(async ({ file, today, other, scenario, month, before, after, fault, replacement, id }) => {
          const app = window.app
          const first = app.workspace.getLeavesOfType("taskchute-view")[0].view
          const leaf = app.workspace.getLeaf("split")
          await leaf.setViewState({type:"taskchute-view",active:false})
          const second = leaf.view
          if (first === second || first.dayStateFiles === second.dayStateFiles) throw new Error("need two views")
          const current = await first.getDayState(today)
          await second.getDayState(other)
          const vault = app.vault
          const raw = JSON.parse(await vault.adapter.read(file))
          raw.days[other].comments.push({id:"incoming",text:"incoming",at:Date.now(),updatedAt:Date.now()})
          await vault.adapter.write(file, JSON.stringify(raw))
          const reading = fault || scenario === "import-read" || scenario === "import-later"
          const op = reading ? "read" : "modify"
          const io = vault[op].bind(vault)
          const gate = Promise.withResolvers()
          const arrived = Promise.withResolvers()
          vault[op] = async (f, ...args) => {
            if (f.path !== file) return io(f, ...args)
            vault[op] = io
            const result = reading ? await io(f, ...args) : undefined
            arrived.resolve()
            await gate.promise
            return reading ? result : io(f, ...args)
          }
          const save = () => {
            current.comments.push({id:"added",text:"added",at:Date.now(),updatedAt:Date.now()})
            return first.persistDayState(today)
          }
          const merge = (view = second) => {
            view.pendingExternalMergeMonthKeys.add(month)
            view.pendingReloadAfterBarrier = true
            return view.processBarrierPendingExternalChanges()
          }
          const early = reading ? merge() : scenario === "import-rename" ? first.dayStateManager.renameTaskPath(before, after) : save()
          await arrived.promise
          window.marks.push(op + " held")
          const late = reading ? save() : merge()
          if (fault) {
            await late
            const writes = () => window.marks.filter(item=>item.startsWith("disk ")).length
            const count = writes()
            if (count !== 1) throw new Error("missing day save")
            const read = vault.read.bind(vault)
            let failed = 0
            vault.read = async (f,...args) => {
              if (f.path !== file || failed) return read(f,...args)
              failed++
              window.marks.push("failed reread")
              throw new Error("LEV631 injected reread failure")
            }
            gate.resolve()
            await early
            vault.read = read
            if (failed !== 1 || writes() !== count) throw new Error("expected one read error and no write-back")
            const current = JSON.parse(await vault.adapter.read(file))
            if (current.days[other].comments.map(c=>c.text).join() !== "old") throw new Error("expected old before notification")
            window.marks.push("writes after read failure " + (writes()-count))
            if (scenario === "import-more") {
              current.days[other].comments.push({id:"later",text:"later",at:Date.now()+1,updatedAt:Date.now()+1})
              await vault.adapter.write(file, JSON.stringify(current))
            }
            if (scenario === "import-replaced") await app.plugins.plugins[id].dayStateService.restoreMonth(month, replacement)
            const notify = scenario === "import-other" ? first : second
            window.marks.push("notify again")
            await merge(notify)
            const written = writes()
            await merge(notify)
            if (writes() !== written) throw new Error("repeated write on duplicate notification")
            return
          }
          if (scenario === "import-later") {
            await late
            raw.days[other].comments.push({id:"later",text:"later",at:Date.now()+1,updatedAt:Date.now()+1})
            await vault.adapter.write(file, JSON.stringify(raw))
            window.marks.push("second input", JSON.parse(await vault.adapter.read(file)).days[other].comments.map(c=>c.text).join(","))
          }
          await new Promise(resolve => setTimeout(resolve, 50))
          window.marks.push("release " + op)
          gate.resolve()
          await Promise.all([early,late])
          if (scenario === "import-later") await merge()
        }, { file, today, other, scenario, month, before, after, fault, replacement:seed("backup"), id:PLUGIN_ID })
        if (fault) {
          await expect.poll(() => obsidian.errors.length).toBe(1)
          expect(obsidian.errors[0]).toContain("Failed to parse remote state for merge")
          obsidian.errors.splice(0,1)
        }
      } else if (scenario === "C" || retry) {
        await edit("earlier")
        await wait("earlier")
        if (retry) await edit("mid")
        await edit("edited")
        await wait("persist", retry ? 3 : 2)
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
        if (retry && scenario !== "ok") {
          await wait("failing")
          await wait(scenario === "late" ? "reload" : "clear")
          await release("failing")
          await wait("rejected")
          await wait("saved", 2)
          if (scenario === "late") await release("reload")
          await expect.poll(() => obsidian.errors.length).toBe(1)
          expect(obsidian.errors[0]).toContain("LEV631 injected save failure")
          obsidian.errors.splice(0, 1)
        } else await wait("saved", retry ? 3 : 2)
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
      if (scenario.startsWith("import-")) {
        const comments = days[other].comments.map(c=>c.text)
        console.log("IMPORT",scenario,comments)
        if (fault) {
          const restored = scenario === "import-replaced"
          const expected = restored ? ["backup"] : ["old"]
          if (!restored && !faultControl) expected.push("incoming")
          if (scenario === "import-more") expected.push("later")
          expect(comments.slice().sort()).toEqual(expected.sort())
          expect(observed).toEqual(restored ? [["first"],"backup",before] : [["added","first"],"old",before])
          return
        }
        if (scenario === "import-rename") {
          const hidden = days[other].hiddenRoutines.map(row=>row.path).sort()
          console.log("HIDDEN",JSON.stringify(hidden))
          expect(hidden).toEqual(syncControl ? [after,before].sort() : [after])
          expect(observed).toEqual([["first"],"old",after])
        } else expect(observed).toEqual([["added","first"],"old",before])
        if (scenario === "import-later") expect(await page.evaluate(() => window.marks)).toContain("old,incoming,later")
        expect(comments).toEqual(intermediate ? ["old"] : scenario === "import-later" && !syncControl ? ["old","incoming","later"] : ["old","incoming"])
      } else if (retry) expect(observed).toEqual([[intermediate && scenario === "late" ? "first" : "edited"],"backup",before])
      else if (intermediate && scenario === "submit0") expect(observed).toEqual([["added","first"],"old",before])
      else if (intermediate && scenario === "submit1") expect(observed).toEqual([["first"],"old",after])
      else if (scenario === "C") expect(observed).toEqual([["edited"], control ? "old" : "backup", before])
      else expect(observed).toEqual([scenario === "A" && control ? ["first"] : ["added","first"], "old", scenario === "B" && control ? before : after])
    } finally {
      console.log("ORDER", scenario, await page.evaluate(() => {
        Object.values(window.waits).forEach(release => release())
        return window.marks
      }))
    }
  })
})
